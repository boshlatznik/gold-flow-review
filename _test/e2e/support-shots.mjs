// חלונית העזרה (הבעלים 9.12.2026; components/support-help.tsx, support-trouble.tsx) — בדפדפן, במחשב וברוחב טלפון, עם צילומי מסך.
// שרת Vite בתוך התהליך, מסד PGlite בזיכרון, התחברות אמיתית. העוזר: במקום הרשת — תשובה קבועה (setSupportAiFetcher, globalThis משותף).
// בודק: כפתור "עזרה" בכל שלב באשף, החלונית נפתחת (עזרה למסך + העוזר + פתיחת פנייה), שאלה → תשובה עם קישור מהרשימה, פנייה נשלחת,
// שלב שנכשל (מייל לא מאושר בשלב 3) → "השלב לא הושלם" עם נסו שוב / העוזר / פנייה, ונפתחה פנייה במסד. בלי גלילה לרוחב.
//   node _test/e2e/support-shots.mjs [outDir]      (פורט 8088: ברשימת המקורות המקומיים של Better Auth, 8080–8089)
import fs from "node:fs";
import path from "node:path";

const PORT = 8088;
const BASE = `http://localhost:${PORT}`;
const out = process.argv[2] || "_test/e2e/out/support";
fs.mkdirSync(out, { recursive: true });
delete process.env.DATABASE_URL;
delete process.env.VITE_AUTH_ENABLED;
process.env.PLANT_SIGNUP = "open";
process.env.MACHINE_BREAKS ||= "off";
process.env.XAI_API_KEY = "e2e-test-key";
delete process.env.AI_GATEWAY_API_KEY;

const { createServer } = await import("vite");
const { chromium } = await import("playwright");
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: "localhost" }, optimizeDeps: { exclude: ["@napi-rs/canvas"] }, logLevel: "warn" });
await server.listen();
const db = await server.ssrLoadModule("/src/lib/db.ts");
const sql = await db.getSql();
const ai = await server.ssrLoadModule("/src/lib/mes/support-ai.server.ts");
const aiCalls = [];
ai.setSupportAiFetcher(async (_url, init) => {
  const body = JSON.parse(String(init.body));
  aiCalls.push(body);
  const content = JSON.stringify({ answer: "Open Manage → Printers and check the station printer is connected.", links: [{ path: "/manage?tab=printers", label: "Printers" }] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
});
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
    await page.screenshot({ path: file, fullPage: false });
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    if (widths.scroll > widths.inner) throw new Error(`${label} ${name}: page scrolls sideways (${widths.scroll} > ${widths.inner})`);
    shots.push({ file, ...widths });
  };
  const email = `help-${label}-${Date.now()}@new-plant.test`;
  await page.goto(`${BASE}/start`, { waitUntil: "networkidle", timeout: 180_000 });
  await page.getByText("פתיחת מפעל ב־GOLD FLOW").first().waitFor({ timeout: 60_000 });
  // שלב 1, לפני ההרשמה: העזרה הכתובה בלבד
  // התנאים בשלב 1 מזכירים את העוזר ואת הספק
  await page.getByTestId("start-ai-terms").getByText("ספק: xAI").waitFor();
  await page.getByTestId("support-help").click();
  const panel = page.getByRole("dialog", { name: "עזרה ותמיכה" });
  await panel.waitFor();
  await panel.getByText("החשבון: שם, אימייל וסיסמה").waitFor();
  await panel.getByText("הירשמו או התחברו קודם").waitFor();
  await shot("1-guest-help");
  await panel.getByRole("button", { name: "סגירה" }).click();
  await page.getByLabel("שם מלא").fill("דנה מנהלת");
  await page.getByLabel("אימייל").fill(email);
  await page.getByLabel("סיסמה (8 תווים לפחות)").fill("owner-pass-1");
  await page.getByText("אני מאשר/ת פתיחת מפעל חדש").click();
  await page.getByRole("button", { name: "הרשמה והמשך" }).click();
  await page.getByText("שלב 2 מתוך 9").first().waitFor({ timeout: 60_000 });
  // שלב 2: החלונית עם העוזר
  await page.getByTestId("support-help").click();
  await panel.waitFor();
  await panel.getByText("פרטי המפעל: שם, מדינה").waitFor();
  await panel.getByText("ספק: xAI").waitFor();
  await shot("2-panel");
  await panel.getByLabel("כתבו את השאלה שלכם…").fill("איך מחברים מדפסת? הטלפון שלי 050-1234567");
  await panel.getByRole("button", { name: "שליחה", exact: true }).click();
  await panel.getByText("Open Manage → Printers").waitFor({ timeout: 60_000 });
  await panel.getByRole("link", { name: "Printers" }).waitFor();
  if (JSON.stringify(aiCalls.at(-1)).includes("1234567")) throw new Error("the phone number reached the AI");
  await shot("3-answer");
  await panel.getByRole("button", { name: "פתיחת פנייה" }).click();
  await panel.getByLabel("תארו במילים שלכם").fill("לא מצליח לחבר מדפסת");
  await panel.getByRole("button", { name: "שליחת הפנייה" }).click();
  await panel.getByText("הפנייה נשלחה").waitFor();
  await panel.getByText("לא מצליח לחבר מדפסת").waitFor();
  await shot("4-request-sent");
  await panel.getByRole("button", { name: "סגירה" }).click();
  // שלב 3 בלי מייל מאושר: השלב נכשל — "השלב לא הושלם" + פנייה שנפתחה לבד
  await page.getByLabel("שם המפעל").fill(`מפעל ${label}`);
  await page.getByRole("button", { name: "המשך" }).click();
  await page.getByText("שלב 3 מתוך 9").first().waitFor();
  await page.getByRole("button", { name: "המשך" }).click();
  const trouble = page.getByTestId("step-trouble");
  await trouble.waitFor();
  await trouble.getByText("השלב לא הושלם").waitFor();
  await trouble.getByRole("button", { name: "נסו שוב" }).waitFor();
  await trouble.getByRole("button", { name: "שאלו את העוזר" }).waitFor();
  await trouble.getByRole("button", { name: "פתיחת פנייה" }).waitFor();
  await shot("5-step-failed");
  // הדיווח האוטומטי נשמר
  let auto = [];
  for (let i = 0; i < 20 && !auto.length; i++) {
    auto = await sql`select i.kind, i.step, i.severity from support_issues i join "user" u on u.id = i.user_id where u.email = ${email} and i.kind = 'wizard_step'`;
    if (!auto.length) await page.waitForTimeout(500);
  }
  if (auto[0]?.step !== "3" || auto[0]?.severity !== "high") throw new Error(`expected an automatic high issue for step 3, got ${JSON.stringify(auto)}`);
  const requests = await sql`select count(*)::int as n from support_issues i join "user" u on u.id = i.user_id where u.email = ${email} and i.kind = 'help_request'`;
  if (requests[0]?.n !== 1) throw new Error("the request opened from the panel should be saved once");
  await context.close();
  return { label, errors };
}

try {
  const results = [await walk("desktop", { viewport: { width: 1280, height: 800 } }), await walk("phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })];
  const bad = results.filter((r) => r.errors.length);
  console.log(JSON.stringify({ results, shots, aiCalls: aiCalls.length }, null, 1));
  if (bad.length) throw new Error(`page errors: ${JSON.stringify(bad)}`);
} finally {
  await browser.close();
  await server.close();
}
