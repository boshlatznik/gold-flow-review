// Attendance stage 1 end to end in the real app (module attendance, the owner 8.12.2026). Not a test; run by hand:
//   E2E_BROWSER=chromium SHOTS=<dir> [KIOSK_DIR=<folder with kiosk.html>] node _test/e2e/attendance-shots.mjs
// The harness runs with sign-in off (one dev user): the dev user sets up as the owner, then acts as a GOLD FLOW worker on a phone
// viewport with a Chromium virtual authenticator (user verification on): registers the phone from the one-time link, punches in and,
// 15 s later, out from the kiosk's codes; then the owner again: the attendance screen, the export, the Adkanit numbers import.
// KIOSK_DIR: serve the offline kiosk page (public/attendance-kiosk/kiosk.html) from there when it is not in public/ yet.
// Writes the screenshots, kiosk.txt and adclock.dat into SHOTS and prints the file's bytes.
import fs from "node:fs";
import path from "node:path";
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
const out = process.env.SHOTS || ".";
fs.mkdirSync(out, { recursive: true });
const app = await startApp();
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
try {
  const { plantId } = await app.call(API, "bootstrap", { plantName: "מפעל דוגמה" });
  const dev = (await app.sql`select user_id from members where plant_id = ${plantId} limit 1`)[0].user_id;
  await app.sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'attendance', true, 'הדגמה') on conflict do nothing`;
  await app.sql`insert into "user" (id, name, email, "emailVerified") values ('demo-w2', 'עובד ב', 'demo-w2@t.test', true)`;
  await app.sql`insert into members (user_id, plant_id, display_name, role, roles) values ('demo-w2', ${plantId}, 'עובד ב', 'operator', '')`;
  const { page } = app;
  const context = page.context();
  if (process.env.KIOSK_DIR) {
    await context.route(/\/attendance-kiosk\/kiosk\.html$/, (route) => route.fulfill({ status: 200, contentType: "text/html", body: fs.readFileSync(path.join(process.env.KIOSK_DIR, "kiosk.html")) }));
  }
  const save = async (click, name) => {
    const dl = page.waitForEvent("download");
    await click();
    const d = await dl;
    const p = path.join(out, name);
    await d.saveAs(p);
    return p;
  };

  // ניהול → שעון נוכחות: create the clock, download kiosk.txt and the offline page
  await page.goto(`${BASE}/manage?tab=attendance`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("att-devices").waitFor({ timeout: 60_000 });
  await page.getByLabel("שם השעון").fill("כניסה ראשית");
  await page.getByRole("button", { name: "יצירת שעון" }).click();
  await page.getByTestId("att-device").waitFor().catch(async (e) => {
    console.log("SCREEN:", (await page.getByTestId("att-devices").innerText()).slice(0, 600));
    throw e;
  });
  const txtPath = await save(() => page.getByRole("button", { name: /kiosk\.txt/ }).click(), "kiosk.txt");
  const htmlPath = await save(() => page.getByRole("button", { name: "דף לדפדפן (גיבוי)" }).click(), "kiosk.html");
  await shot(page, "1-manage-clock");
  const txt = fs.readFileSync(txtPath, "latin1");
  const cfg = Object.fromEntries(txt.split("\r\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  console.log("kiosk.txt", JSON.stringify(txt.replace(/secret=[^\r]+/, "secret=<hidden>")));

  // the offline page, opened from the disk in Chromium (IE8 / XP are not available here)
  const xp = await context.browser().newPage({ viewport: { width: 1024, height: 768 } });
  await xp.goto(`file://${path.resolve(htmlPath)}`);
  await xp.waitForTimeout(800);
  await xp.screenshot({ path: path.join(out, "2-kiosk-page.png") });
  const { codeAt } = await app.load("/src/modules/attendance/server/code.server.ts");
  const linkNow = () => {
    const t = Math.floor(Date.now() / 15000);
    return `${BASE}/punch?k=${cfg.id}&t=${t}&c=${codeAt(cfg.secret, t)}`;
  };

  // ניהול → עובדים: the second worker's numbers, and the dev user's (the worker below) numbers and phone link
  await page.goto(`${BASE}/manage?tab=people`, { waitUntil: "domcontentloaded" });
  const card = page.locator('[data-testid="att-member"][data-user="demo-w2"]');
  await card.waitFor({ timeout: 30_000 });
  await card.getByLabel("מספר עובד בעדכנית").fill("30041");
  await card.getByLabel("מספר כרטיס בעדכנית").fill("41");
  await card.getByLabel("איפה מחתים").selectOption("goldflow");
  await card.getByRole("button", { name: "שמירה" }).click();
  await card.getByText("נשמר").waitFor();
  const mine = page.locator(`[data-testid="att-member"][data-user="${dev}"]`);
  await mine.getByLabel("מספר עובד בעדכנית").fill("33057");
  await mine.getByLabel("מספר כרטיס בעדכנית").fill("3057");
  await mine.getByLabel("איפה מחתים").selectOption("goldflow");
  await mine.getByRole("button", { name: "שמירה" }).click();
  await mine.getByText("נשמר").waitFor();
  await mine.getByRole("button", { name: "רישום טלפון" }).click();
  await mine.getByTestId("att-enroll-link").waitFor();
  const enrollUrl = (await mine.getByTestId("att-enroll-link").locator("p").first().innerText()).trim();
  await mine.screenshot({ path: path.join(out, "3-worker-card-phone-link.png") });

  // the dev user as a GOLD FLOW worker on a phone with a platform authenticator (face / fingerprint = user verified)
  await app.sql`update members set role = 'operator', roles = '' where user_id = ${dev}`;
  const phone = await context.browser().newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  phone.on("console", (m) => m.type() === "error" && console.log("PHONE CONSOLE:", m.text()));
  const cdp = await phone.context().newCDPSession(phone);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await phone.goto(enrollUrl.replace(/^https?:\/\/[^/]+/, BASE), { waitUntil: "domcontentloaded" });
  await phone.getByTestId("enroll-go").waitFor({ timeout: 60_000 });
  await shot(phone, "4-phone-enroll");
  await phone.getByTestId("enroll-go").click();
  await phone.getByTestId("enroll-done").waitFor();
  await shot(phone, "5-phone-enrolled");

  await phone.goto(linkNow(), { waitUntil: "domcontentloaded" });
  await phone.getByTestId("punch-go").waitFor({ timeout: 60_000 });
  await shot(phone, "6-phone-ready-in");
  await phone.getByTestId("punch-go").click();
  await phone.getByTestId("punch-done").waitFor().catch(async (e) => {
    console.log("PHONE:", await phone.getByTestId("punch").innerText());
    throw e;
  });
  await shot(phone, "7-phone-done-in");
  await phone.reload({ waitUntil: "domcontentloaded" });
  await phone.getByTestId("punch-refused").waitFor();
  await shot(phone, "8-phone-replay");
  await phone.waitForTimeout(16_000);
  await phone.goto(linkNow(), { waitUntil: "domcontentloaded" });
  await phone.getByTestId("punch-go").waitFor();
  await shot(phone, "9-phone-ready-out");
  await phone.getByTestId("punch-go").click();
  await phone.getByTestId("punch-done").waitFor({ timeout: 15_000 }).catch(async (e) => {
    console.log("PHONE2:", await phone.getByTestId("punch").innerText());
    await shot(phone, "debug-out");
    throw e;
  });
  await shot(phone, "10-phone-done-out");
  // the phone removed: the next scan says to ask the manager
  await app.sql`update attendance_passkeys set revoked_at = now() where user_id = ${dev}`;
  await phone.waitForTimeout(16_000);
  await phone.goto(linkNow(), { waitUntil: "domcontentloaded" });
  await phone.getByTestId("punch-refused").waitFor({ timeout: 60_000 });
  await shot(phone, "11-phone-not-registered");
  await app.sql`update attendance_passkeys set revoked_at = null where user_id = ${dev}`;

  // the owner again: /hours — the day, the alerts, the worker's month, the export
  await app.sql`update members set role = 'manager', roles = 'owner' where user_id = ${dev}`;
  const { addPunch } = await app.load("/src/modules/attendance/server/attendance.server.ts");
  const { loadMember } = await app.load("/src/lib/mes/api/core.ts");
  const { israelYmd, addDaysYmd, israelInstant } = await app.load("/src/lib/mes/rules/dates.ts");
  const today = israelYmd(new Date());
  const yesterday = addDaysYmd(today, -1);
  const ownerM = await loadMember(dev);
  const at = (day, hm) => israelInstant(day, Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))).toISOString();
  // worker 2: yesterday in with no exit; today a double scan a minute apart (seeded by hand, as a manager would)
  for (const [day, hm, dir] of [[yesterday, "07:00", "in"], [today, "07:02", "in"], [today, "07:03", "in"]]) await addPunch(app.sql, ownerM, { userId: "demo-w2", at: at(day, hm), direction: dir, reason: "הדגמה" }, new Date());
  await page.goto(`${BASE}/hours`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("att-day-row").first().waitFor({ timeout: 60_000 });
  await page.getByTestId("att-date").click();
  await page.getByTestId("att-calendar").waitFor();
  await page.waitForTimeout(800);
  await shot(page, "12-hours-day");
  await page.getByRole("button", { name: "חריגים" }).first().click();
  await page.getByTestId("att-alert-settings").waitFor();
  await shot(page, "13-hours-alerts");
  // one click: cancel the double scan; then acknowledge the dev user's very short pair with a reason
  await page.locator('[data-testid="att-alert-row"][data-kind="dupScan"]').getByRole("button", { name: "ביטול כפילות" }).click();
  await page.locator('[data-testid="att-alert-row"][data-kind="dupScan"]').waitFor({ state: "detached" });
  const short = page.locator('[data-testid="att-alert-row"][data-kind="shortPair"]').first();
  if (await short.count()) {
    await short.getByRole("button", { name: "אישור" }).click();
    await page.getByPlaceholder("למשל: יצא לספק, אושר").fill("בדיקה בהדגמה");
    await page.getByTestId("att-ack-go").getByRole("button").click();
    await short.waitFor({ state: "detached" });
  }
  await shot(page, "14-hours-alerts-fixed");
  await page.goto(`${BASE}/hours?view=worker&u=${dev}`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("att-month-day").first().waitFor({ timeout: 60_000 });
  await shot(page, "15-hours-worker");
  // the worker's hours report: Excel and PDF downloads, the send with its confirm (the destination masked; a made-up number)
  await app.sql`update members set phone = '0500000009' where user_id = ${dev} and plant_id = ${plantId}`;
  await save(() => page.getByTestId("att-rep-xlsx").click(), "hours-worker.xlsx");
  await save(() => page.getByTestId("att-rep-pdf").click(), "hours-worker.pdf");
  await page.getByTestId("att-rep-wa").click();
  await page.getByTestId("att-rep-confirm").waitFor();
  await shot(page, "15b-hours-worker-send");
  await page.getByTestId("att-rep-confirm").getByRole("button", { name: "ביטול" }).click();
  await page.goto(`${BASE}/hours?view=export`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("att-export").waitFor({ timeout: 60_000 });
  await page.getByLabel("מתאריך").fill(yesterday);
  await page.getByLabel("עד תאריך").fill(today);
  await page.getByRole("button", { name: "ייצוא והורדה" }).click();
  await page.getByTestId("att-export-blocked").waitFor();
  await shot(page, "16-hours-export-blocked");
  await page.getByLabel(/לייצא בכל זאת/).check();
  const datPath = await save(() => page.getByRole("button", { name: "ייצוא והורדה" }).click(), "adclock.dat");
  await page.getByTestId("att-export-result").waitFor();
  await shot(page, "17-hours-export");
  await save(() => page.getByTestId("att-rep-xlsx").click(), "hours-range.xlsx");
  await page.getByTestId("att-rep-mail").click();
  await page.getByTestId("att-rep-confirm").waitFor();
  await shot(page, "17b-hours-export-send");

  // ייבוא מספרים מעדכנית (made-up rows; the ID / address / phone columns are never sent)
  const csv = path.join(out, "employees-sample.csv");
  fs.writeFileSync(csv, "EmpNum,CardNum,Name,IdNumber,Address,Phone,Department,Status\r\n30041,41,עובד ב,000000018,רחוב א 1,050-0000000,אריזה,פעיל\r\n33057,3057,Dev User,000000026,רחוב ב 2,050-0000001,דפוס,פעיל\r\n51000,510,עובד שעזב,000000034,רחוב ג 3,050-0000002,מחסן,לא פעיל\r\n");
  const bodies = [];
  page.on("request", (r) => r.method() === "POST" && r.url().includes("_serverFn") && bodies.push(r.postData() ?? ""));
  await page.goto(`${BASE}/manage?tab=people`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "ייבוא מספרים מעדכנית" }).click();
  await page.getByTestId("att-import-file").setInputFiles(csv);
  await page.getByTestId("att-import-row").first().waitFor();
  await page.getByTestId("att-import").screenshot({ path: path.join(out, "18-import.png") });
  await page.getByRole("button", { name: /שמירת/ }).click();
  await page.getByText(/נשמרו/).waitFor();
  const sent = bodies.join("\n");
  console.log("import requests:", bodies.length, "· any ID / address / phone value in them:", /000000018|000000026|רחוב|050-000000/.test(sent));

  const bytes = fs.readFileSync(datPath);
  console.log("adclock.dat", bytes.length, "bytes");
  console.log(JSON.stringify(bytes.toString("latin1")));
  console.log(bytes.toString("hex").replace(/(.{64})/g, "$1\n"));
} finally {
  await app.close();
}
