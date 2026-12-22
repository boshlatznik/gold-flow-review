// /start — סיור בדפדפן בחמשת השלבים, במחשב וברוחב טלפון, עם צילומי מסך (api/onboarding.ts, routes/start.tsx).
// שרת Vite בתוך התהליך, מסד PGlite בזיכרון, התחברות אמיתית (מייל וסיסמה). אישור המייל — ישירות במסד (אין תיבת OUT בבדיקה).
//   node _test/e2e/start-shots.mjs [outDir]      (פורט 8087: חייב להיות ברשימת המקורות המקומיים של Better Auth, 8080–8089)
import fs from "node:fs";
import path from "node:path";

const PORT = 8087;
const BASE = `http://localhost:${PORT}`;
const out = process.argv[2] || "_test/e2e/out/start";
fs.mkdirSync(out, { recursive: true });
delete process.env.DATABASE_URL;
delete process.env.VITE_AUTH_ENABLED;
process.env.PLANT_SIGNUP = "open";
process.env.MACHINE_BREAKS ||= "off";

const { createServer } = await import("vite");
const { chromium } = await import("playwright");
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: "localhost" }, optimizeDeps: { exclude: ["@napi-rs/canvas"] }, logLevel: "warn" });
await server.listen();
const db = await server.ssrLoadModule("/src/lib/db.ts");
const sql = await db.getSql();
const browser = await chromium.launch();
const shots = [];

async function walk(label, ctxOpts) {
  const context = await browser.newContext({ ...ctxOpts, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await context.route((url) => url.hostname !== "localhost", (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = async (name) => {
    const file = path.join(out, `${label}-${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    // אין גלילה לרוחב בשום שלב (הבעלים 9.12: האשף בטלפון ובמחשב)
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    if (widths.scroll > widths.inner) throw new Error(`${label} ${name}: page scrolls sideways (${widths.scroll} > ${widths.inner})`);
    shots.push({ file, ...widths });
  };
  const email = `owner-${label}-${Date.now()}@new-plant.test`;
  // /start בהזמנה בלבד (0359): הזמנה חד־פעמית ישירות במסד — נשמר רק ה־sha256 (hex) של הקישור
  const token = `inv_${(await import("node:crypto")).randomBytes(24).toString("base64url")}`;
  const tokenHash = (await import("node:crypto")).createHash("sha256").update(token).digest("hex");
  await sql`insert into plant_invites (id, token_hash, expires_at) values (${`inv-${label}-${Date.now()}`}, ${tokenHash}, now() + interval '1 day')`;
  await page.goto(`${BASE}/start?invite=${token}`, { waitUntil: "networkidle", timeout: 180_000 });
  await page.getByText("פתיחת מפעל ב־GOLD FLOW").first().waitFor({ timeout: 60_000 });
  // שלב 1
  await page.getByLabel("שם מלא").fill("דנה מנהלת");
  await page.getByLabel("אימייל").fill(email);
  await page.getByLabel("סיסמה (8 תווים לפחות)").fill("owner-pass-1");
  await page.getByText("אני מאשר/ת פתיחת מפעל חדש").click();
  await shot("1-account");
  await page.getByRole("button", { name: "הרשמה והמשך" }).click();
  await page.getByText("שלב 2 מתוך 9").first().waitFor({ timeout: 60_000 });
  // שלב 2
  await page.getByLabel("שם המפעל").fill(`מפעל ${label}`);
  await shot("2-factory");
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  // שלב 3
  await page.getByText("שלב 3 מתוך 9").first().waitFor();
  // כל התחנות ברשימה; מוחקים את מה שאין (×), מכונה נוספת לדפוס, שטאנץ אצל ספק, ותחנה שלא ברשימה
  await page.getByRole("listitem", { name: "הדפסה", exact: true }).waitFor();
  await shot("3-production-full");
  for (const st of ["קבלה", "פויל", "UV", "למינציה", "הצמדה", "חלונות", "חיתוך"]) await page.getByRole("button", { name: `הסרת השלב: ${st}`, exact: true }).click();
  await page.getByRole("listitem", { name: "הדפסה", exact: true }).getByLabel("שם המכונה").first().fill("KBA 105");
  await page.getByRole("button", { name: "+ מכונה: הדפסה", exact: true }).click();
  await page.getByRole("listitem", { name: "שטאנץ", exact: true }).getByText("אצל ספק").click();
  // "אצל ספק" → בוחרים ספק: חדש, עם שם, טלפון ומייל
  await page.getByRole("listitem", { name: "שטאנץ", exact: true }).getByLabel("שם הספק").fill("ג.ר אריזות");
  await page.getByRole("listitem", { name: "שטאנץ", exact: true }).getByLabel("טלפון").fill("050-1234567");
  await page.getByRole("button", { name: "+ תחנה שלא ברשימה" }).click();
  await shot("3-production");
  // בלי מייל מאושר המפעל לא נוצר — נשארים בשלב 3 עם הודעה
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  await page.getByText("אשרו קודם את האימייל").first().waitFor();
  await shot("3-unverified");
  // אישור המייל (במקום הקישור במייל), ואז "המשך" — המפעל נוצר (ממתין)
  await sql`update onboarding_journeys set email_verified_at = now() where user_id = (select id from "user" where email = ${email})`;
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  await page.getByText("שלב 4 מתוך 9").first().waitFor();
  const pending = (await sql`select j.plant_id, j.plant_ready_at from onboarding_journeys j join "user" u on u.id = j.user_id where u.email = ${email}`)[0];
  if (!pending?.plant_id || pending.plant_ready_at) throw new Error("the plant should exist, pending, after step 3");
  const sup = await sql`select p.name from partners p join plant_stages s on s.default_partner_id = p.id and s.plant_id = p.plant_id where p.plant_id = ${pending.plant_id} and s.id = 'die'`;
  if (sup[0]?.name !== "ג.ר אריזות") throw new Error("the die station's supplier should be saved");
  await shot("4-fields-stub");
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  await page.getByText("שלב 5 מתוך 9").first().waitFor();
  // שלב 5 — השרת: בשרת המקומי אין גרסה מפורסמת וחיבור השרתים לא מוגדר → "השלמה מאוחר יותר"
  await page.getByTestId("start-server-none").waitFor();
  await shot("5-server");
  if (!(await page.getByRole("button", { name: "המשך", exact: true }).isDisabled())) throw new Error("step 5: continue must wait for the server or 'complete later'");
  // הבעלים 13.12: "בדיקה שהכל תקין" — שרת של המפעל מדווח (מודול אחד נכשל, מעט מקום בדיסק), והשלב מראה רשימת בדיקות
  await sql`insert into servers (id, plant_id, kind, name, computer, public_key, last_hello_at, roles, modules, version, status)
    values (${`srv-${label}-${Date.now()}`}, ${pending.plant_id}, 'plant', 'GF', 'OFFICE-PC', 'k', now(), '["main","print"]'::jsonb, '["backup","monitor","print","printers"]'::jsonb, '0.13.0',
      '{"modules":{"backup":"running","monitor":"running","print":{"state":"failed"},"printers":"running"},"disk":{"freeGb":6.5}}'::jsonb)`;
  await page.getByRole("button", { name: "בדיקה עכשיו" }).click();
  await page.getByTestId("start-server-health").waitFor();
  if ((await page.getByTestId("start-server-health").getAttribute("data-level")) !== "bad") throw new Error("step 5: a failed module must show red");
  await shot("5-server-checks");
  // START_SHOTS_UNTIL=5 — רק עד שלב השרת (צילום מהיר של שלב אחד)
  if (process.env.START_SHOTS_UNTIL === "5") {
    await context.close();
    return { label, errors };
  }
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  await page.getByText("שלב 6 מתוך 9").first().waitFor();
  await shot("6-printers-stub");
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  await page.getByText("שלב 7 מתוך 9").first().waitFor();
  await shot("7-import-stub");
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  // שלב 8
  await page.getByText("שלב 8 מתוך 9").first().waitFor();
  await page.getByRole("button", { name: "+ אדם" }).click();
  await page.getByLabel("שם").last().fill("יוסי כהן");
  await page.getByRole("button", { name: "+ אדם" }).click();
  await page.getByLabel("שם").last().fill("רון אדמין");
  await page.getByLabel("תפקיד").last().selectOption("admin");
  await page.getByPlaceholder("אימייל").last().fill(`ron-${label}-${Date.now()}@new-plant.test`);
  await shot("8-team");
  await page.getByRole("button", { name: "המשך", exact: true }).click();
  // שלב 9 — "פתיחת המפעל" (רענון: המסך יודע שהמייל אושר)
  await page.getByText("שלב 9 מתוך 9").first().waitFor();
  await page.reload({ waitUntil: "load" });
  await page.getByText("שלב 9 מתוך 9").first().waitFor();
  await shot("9-modules");
  await page.getByRole("button", { name: "פתיחת המפעל" }).click();
  await page.getByText("המפעל נפתח!").waitFor({ timeout: 60_000 });
  await shot("10-done-cards");
  const plant = (await sql`select p.edition, (select count(*)::int from machines m where m.plant_id = p.id) machines, (select count(*)::int from members m where m.plant_id = p.id) members from plants p where p.name = ${`מפעל ${label}`}`)[0];
  // מסך הבית: הרשימה של המפעל החדש
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  // במחשב רחב "/" עובר ל«היום» (/floor): מחכים שהמסך יתייצב, ואז לרשימה
  await page.waitForTimeout(3000);
  await page.getByText("המפעל החדש — הצעדים הבאים").waitFor({ timeout: 60_000 });
  await page.getByText("הדפסה ישירה בלי חלון הדפסה").waitFor();
  await shot("11-home-checklist");
  await context.close();
  return { label, plant, errors };
}

try {
  const results = [await walk("desktop", { viewport: { width: 1280, height: 800 } }), await walk("phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })];
  console.log(JSON.stringify({ results, shots }, null, 1));
} finally {
  await browser.close();
  await server.close();
}
