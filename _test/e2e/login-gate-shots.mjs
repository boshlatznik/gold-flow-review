// Site login from the clock (the owner 14.12.2026), in the real app. Run by hand:
//   E2E_BROWSER=chromium SHOTS=<dir> node _test/e2e/login-gate-shots.mjs
// The dev user becomes a worker who punches on GOLD FLOW, with the plant's switch on. Checks: never granted = only the punch screen
// opens ("לא החתמת כניסה"); granted = the site works; revoked = "<name> יצא בשעון. להישאר מחובר בשם <name>?" with 5 minutes,
// and no answer = the computer leaves to /login. Exit code 1 on any failed check.
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
const { BASE, startApp } = await import("./harness.mjs");

const out = process.env.SHOTS || ".";
fs.mkdirSync(out, { recursive: true });
const app = await startApp();
let failed = false;
try {
  await app.call("/src/lib/mes/api.ts", "bootstrap", { plantName: "מפעל דוגמה" });
  const [{ plant_id: plantId }] = await app.sql`select plant_id from members limit 1`;
  await app.sql`insert into plant_modules (plant_id, module_id, enabled) values (${plantId}, 'attendance', true) on conflict (plant_id, module_id) do update set enabled = true`;
  await app.sql`insert into attendance_settings (plant_id, require_passkey, login_needs_punch) values (${plantId}, false, true)
    on conflict (plant_id) do update set login_needs_punch = true`;
  await app.sql`update members set role = 'operator', roles = 'production', punch_source = 'goldflow', display_name = 'יוסי', login_allowed = false, login_changed_at = null`;
  const context = app.page.context();

  // never granted: only the punch screen
  const page = await context.newPage();
  await page.goto(`${BASE}/centers`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("gate-not-in").waitFor({ timeout: 120_000 });
  assert.match(await page.getByTestId("gate-not-in").innerText(), /לא החתמת כניסה/);
  await page.screenshot({ path: path.join(out, "1-not-in.png") });
  console.log("never granted: punch screen only");

  // granted (an entry punch): the site works
  await app.sql`update members set login_allowed = true, login_changed_at = now()`;
  await new Promise((r) => setTimeout(r, 31_000)); // the member cache (30 s)
  await page.goto(`${BASE}/centers`, { waitUntil: "domcontentloaded" });
  await page.locator("h1").first().waitFor({ timeout: 120_000 });
  assert.equal(await page.getByTestId("gate-not-in").count(), 0, "granted: no gate screen");
  console.log("granted: site opens");

  // revoked (an exit punch) while signed in: asked, 5 minutes, then signed out
  await app.sql`update members set login_allowed = false, login_changed_at = now()`;
  await new Promise((r) => setTimeout(r, 31_000));
  await page.clock.install();
  await page.goto(`${BASE}/centers`, { waitUntil: "domcontentloaded" });
  const ask = page.getByTestId("sign-out-ask");
  await ask.waitFor({ timeout: 120_000 });
  const text = await ask.innerText();
  assert.match(text, /יוסי יצא בשעון/);
  assert.match(text, /להישאר מחובר בשם יוסי/);
  await page.screenshot({ path: path.join(out, "2-revoked-ask.png") });
  await page.clock.fastForward("05:01");
  await page.clock.runFor(2_000);
  await page.waitForURL(/\/login/, { timeout: 30_000 });
  console.log("revoked: asked with the name, signed out after 5 minutes");
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await app.close();
}
process.exit(failed ? 1 : 0);
