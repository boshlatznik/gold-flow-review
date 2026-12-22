// "להתנתק?" for an owner after 10 quiet minutes (the owner 14.12.2026), in the real app with the browser's clock moved forward. Run by hand:
//   E2E_BROWSER=chromium SHOTS=<dir> node _test/e2e/owner-idle-shots.mjs
// The harness's dev user opens the plant, so it is its owner. Checks: nothing at 9 minutes; the question at 10 with 5:00 left;
// "stay" closes it and the count starts again; a second tab's activity keeps the first one signed in; no answer for 5 more minutes =
// the computer leaves to /login. A worker never sees it. The owner's phone and a computer marked "private" are never asked (the owner 16.12). Exit code 1 on any failed check.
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
  const context = app.page.context();
  const page = await context.newPage();
  await page.clock.install({ time: new Date("2026-12-14T10:00:00+02:00") });
  await page.goto(`${BASE}/floor`, { waitUntil: "domcontentloaded" });
  await page.locator("h1").first().waitFor({ timeout: 120_000 });
  await page.clock.runFor(2_000);
  const ask = page.getByTestId("sign-out-ask");

  await page.clock.fastForward("09:00");
  await page.clock.runFor(2_000);
  assert.equal(await ask.count(), 0, "nothing after 9 quiet minutes");

  await page.clock.fastForward("01:01");
  await page.clock.runFor(2_000);
  await ask.waitFor({ timeout: 10_000 });
  const text = await ask.innerText();
  assert.match(text, /עדיין כאן\?/);
  assert.match(text, /לא הייתה פעילות באתר 10 דקות/);
  assert.match(text, /4:5\d/, "about five minutes left");
  await page.screenshot({ path: path.join(out, "1-owner-asked.png") });

  // a passing mouse does not answer the question
  await page.mouse.move(300, 300);
  await page.mouse.move(320, 340);
  await page.clock.runFor(2_000);
  assert.equal(await ask.count(), 1, "mouse movement alone keeps the question");

  await page.getByTestId("sign-out-ask-stay").click();
  await page.clock.runFor(2_000);
  assert.equal(await ask.count(), 0, "'stay' closes it");

  // another tab of the site was used: this tab is not asked
  await page.clock.fastForward("08:00");
  await page.evaluate(() => {
    localStorage.setItem("gf-last-activity", String(Date.now()));
    window.dispatchEvent(new StorageEvent("storage", { key: "gf-last-activity" }));
  });
  await page.clock.fastForward("05:00");
  await page.clock.runFor(2_000);
  assert.equal(await ask.count(), 0, "activity in another tab counts");

  // asked again, no answer for 5 minutes: the computer signs out (leaves to /login)
  await page.clock.fastForward("05:01");
  await page.clock.runFor(2_000);
  await ask.waitFor({ timeout: 10_000 });
  await page.clock.fastForward("05:01");
  await page.clock.runFor(2_000);
  await page.waitForURL(/\/login/, { timeout: 30_000 });
  console.log("owner: asked at 10 min, stay works, other tab counts, signed out after 5 more minutes");

  // the owner's private devices are never asked (the owner 16.12): a phone, and a computer marked "private" from the question
  const phonePage = await context.newPage();
  await phonePage.setViewportSize({ width: 390, height: 844 });
  await phonePage.clock.install({ time: new Date("2026-12-16T10:00:00+02:00") });
  await phonePage.goto(`${BASE}/floor`, { waitUntil: "domcontentloaded" });
  await phonePage.locator("h1").first().waitFor({ timeout: 120_000 });
  await phonePage.clock.fastForward("20:00");
  await phonePage.clock.runFor(2_000);
  assert.equal(await phonePage.getByTestId("sign-out-ask").count(), 0, "a phone is never asked");
  assert.match(phonePage.url(), /\/floor/, "the phone stays signed in");
  await phonePage.close();
  console.log("owner phone: never asked");

  const pc = await context.newPage();
  await pc.clock.install({ time: new Date("2026-12-16T11:00:00+02:00") });
  await pc.goto(`${BASE}/floor`, { waitUntil: "domcontentloaded" });
  await pc.locator("h1").first().waitFor({ timeout: 120_000 });
  await pc.evaluate(() => localStorage.removeItem("gf-owner-private-device"));
  await pc.clock.fastForward("10:01");
  await pc.clock.runFor(2_000);
  await pc.getByTestId("sign-out-ask").waitFor({ timeout: 10_000 });
  await pc.screenshot({ path: path.join(out, "2-owner-private-button.png") });
  await pc.getByTestId("sign-out-ask-private").click();
  await pc.clock.runFor(2_000);
  assert.equal(await pc.getByTestId("sign-out-ask").count(), 0, "'private device' closes it");
  await pc.clock.fastForward("30:00");
  await pc.clock.runFor(2_000);
  assert.equal(await pc.getByTestId("sign-out-ask").count(), 0, "a private computer is not asked again");
  assert.match(pc.url(), /\/floor/, "and stays signed in");
  await pc.reload({ waitUntil: "domcontentloaded" });
  await pc.locator("h1").first().waitFor({ timeout: 120_000 });
  await pc.clock.fastForward("16:00");
  await pc.clock.runFor(2_000);
  assert.equal(await pc.getByTestId("sign-out-ask").count(), 0, "remembered after a reload");
  await pc.close();
  console.log("owner computer marked private: never asked again");

  // a worker is never asked
  await app.sql`update members set role = 'operator', roles = ''`;
  const worker = await context.newPage();
  await worker.clock.install({ time: new Date("2026-12-14T11:00:00+02:00") });
  await worker.goto(`${BASE}/centers`, { waitUntil: "domcontentloaded" });
  await worker.locator("h1").first().waitFor({ timeout: 120_000 });
  await worker.clock.fastForward("16:00");
  await worker.clock.runFor(2_000);
  assert.equal(await worker.getByTestId("sign-out-ask").count(), 0, "a worker is not asked");
  console.log("worker: never asked");
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await app.close();
}
process.exit(failed ? 1 : 0);
