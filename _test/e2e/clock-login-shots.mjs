// Sign in by the entrance clock's QR (the owner 13.12.2026), end to end in the real app. Run by hand:
//   E2E_BROWSER=chromium SHOTS=<dir> node _test/e2e/clock-login-shots.mjs
// The harness runs with sign-in off (one dev user), so the login screen is captured as the server renders it (JavaScript off), and the
// sign-in itself is driven through the screen's own flow (clock-sign-in-flow.ts) on a phone page with a Chromium virtual authenticator:
// the dev user enrols the phone from the one-time link, then the clock's code + the phone's passkey open a Better Auth session for that
// user (a row in "session" and the session cookie), and no punch is written. A code from a minute ago and a phone with no passkey are
// refused. Exit code 1 on any failed check.
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
// sign-out checks the request's origin against the trusted local ports 8080–8089 (src/lib/auth/server.ts); the harness's 8098 is not one
process.env.E2E_PORT ||= "8086";
const { BASE, startApp } = await import("./harness.mjs");

const out = process.env.SHOTS || ".";
fs.mkdirSync(out, { recursive: true });
const app = await startApp();
const FLOW = "/src/modules/attendance/ui/clock-sign-in-flow.ts";
let failed = false;
try {
  const { plantId } = await app.call("/src/lib/mes/api.ts", "bootstrap", { plantName: "מפעל דוגמה" });
  const dev = (await app.sql`select user_id from members where plant_id = ${plantId} limit 1`)[0].user_id;
  await app.sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'attendance', true, 'הדגמה') on conflict do nothing`;
  await app.sql`update members set punch_source = 'goldflow' where user_id = ${dev}`;
  const core = await app.load("/src/lib/mes/api/core.ts");
  const att = await app.load("/src/modules/attendance/server/attendance.server.ts");
  const keys = await app.load("/src/modules/attendance/server/passkey.server.ts");
  const { codeAt } = await app.load("/src/modules/attendance/server/code.server.ts");
  const owner = await core.loadMember(dev);
  const deviceId = await att.createDevice(app.sql, owner, "כניסה ראשית");
  const { secret } = await att.deviceSecret(app.sql, plantId, deviceId);
  const linkAt = (ms) => {
    const t = Math.floor(ms / 15000);
    return { k: deviceId, t, c: codeAt(secret, t) };
  };

  // the login screen as the server renders it: three ways in, and the clock panel when the phone's camera opened the clock's link
  const browser = app.page.context().browser();
  const still = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 }, locale: "he-IL" });
  const s = await still.newPage();
  await s.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await s.getByTestId("login-tab-clock").waitFor({ timeout: 60_000 });
  await s.screenshot({ path: path.join(out, "1-login-three-tabs.png"), fullPage: true });
  const l0 = linkAt(Date.now());
  await s.goto(`${BASE}/login?next=${encodeURIComponent(`/punch?k=${l0.k}&t=${l0.t}&c=${l0.c}`)}`, { waitUntil: "domcontentloaded" });
  await s.getByTestId("clock-sign-in").waitFor({ timeout: 60_000 });
  assert.match(await s.getByTestId("clock-go").innerText(), /כניסה עם הזיהוי בטלפון/);
  await s.screenshot({ path: path.join(out, "2-login-from-clock-link.png"), fullPage: true });
  await still.close();

  // a phone with no passkey yet: refused, no session
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  phone.on("console", (m) => m.type() === "error" && console.log("PHONE CONSOLE:", m.text()));
  const cdp = await phone.context().newCDPSession(phone);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await phone.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  const signIn = (link) => phone.evaluate(([m, l]) => import(m).then((x) => x.clockSignIn(l)), [FLOW, link]);
  const none = await signIn(linkAt(Date.now()));
  console.log("no passkey yet:", JSON.stringify(none));
  assert.deepEqual(none, { ok: false, error: "passkeyFailed" });

  // enrol the phone (the one-time link, as the worker card makes it)
  const { token } = await keys.createEnrollLink(app.sql, owner, dev, new Date());
  await phone.goto(`${BASE}/punch/enroll?token=${token}`, { waitUntil: "domcontentloaded" });
  await phone.getByTestId("enroll-go").waitFor({ timeout: 60_000 });
  await phone.getByTestId("enroll-go").click();
  await phone.getByTestId("enroll-done").waitFor();
  const creds = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  assert.equal(creds.credentials.length, 1);
  assert.equal(creds.credentials[0].isResidentCredential, true);

  const before = Number((await app.sql`select count(*)::int as n from session where "userId" = ${dev}`)[0].n);
  // a photo of the QR from a minute ago: refused
  const stale = await signIn(linkAt(Date.now() - 60_000));
  console.log("stale code:", JSON.stringify(stale));
  assert.deepEqual(stale, { ok: false, error: "expired" });
  // the clock's code now + the phone's passkey: signed in as the phone's user
  const ok = await signIn(linkAt(Date.now()));
  console.log("sign-in:", JSON.stringify(ok));
  assert.deepEqual(ok, { ok: true });
  const after = Number((await app.sql`select count(*)::int as n from session where "userId" = ${dev}`)[0].n);
  assert.equal(after, before + 1, "a new session for the phone's user");
  const cookies = await phone.context().cookies(BASE);
  assert.ok(cookies.some((c) => /session_token/.test(c.name)), `session cookie set: ${cookies.map((c) => c.name).join(", ")}`);
  const punches = Number((await app.sql`select count(*)::int as n from attendance_events where plant_id = ${plantId}`)[0].n);
  assert.equal(punches, 0, "signing in is not a punch");
  const logged = await app.sql`select result from attendance_attempts where plant_id = ${plantId} and user_id = ${dev}`;
  assert.deepEqual(logged.map((r) => r.result), ["login"]);
  console.log("OK: session opened for", dev, "with no punch");

  // after the sign-in: the clock-scan button at the top of the worker's screens, and an exit punch signs the worker out
  await phone.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await phone.getByTestId("clock-scan-button").waitFor({ timeout: 60_000 });
  await phone.screenshot({ path: path.join(out, "3-header-clock-button.png") });
  const punchAt = async (dir) => {
    const l = linkAt(Date.now());
    await phone.goto(`${BASE}/punch?k=${l.k}&t=${l.t}&c=${l.c}`, { waitUntil: "domcontentloaded" });
    await phone.getByTestId("punch-go").waitFor({ timeout: 60_000 });
    await phone.getByRole("button", { name: dir === "in" ? /^כניסה$/ : /^יציאה$/ }).first().click();
    await phone.getByTestId("punch-go").click();
    await phone.getByTestId("punch-done").waitFor({ timeout: 30_000 });
  };
  await punchAt("in");
  assert.equal(await phone.getByTestId("punch-signing-out").count(), 0, "an entry punch keeps the worker signed in");
  await phone.waitForTimeout(16_000); // the next code step: one punch per step
  await punchAt("out");
  await phone.getByTestId("punch-signing-out").waitFor();
  await phone.screenshot({ path: path.join(out, "4-exit-signing-out.png") });
  await phone.waitForURL(/\/login/, { timeout: 30_000 });
  const left = Number((await app.sql`select count(*)::int as n from session where "userId" = ${dev}`)[0].n);
  assert.equal(left, after - 1, "the exit punch closed the session");
  const dirs = await app.sql`select cur_dir from attendance_events where plant_id = ${plantId} order by cur_at`;
  assert.deepEqual(dirs.map((r) => r.cur_dir), ["in", "out"]);
  console.log("OK: exit punch signed the worker out");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await app.close();
}
process.exit(failed ? 1 : 0);
