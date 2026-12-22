// בדיקות דפדפן אמיתי: שרת ה־dev של Vite רץ בתוך תהליך הבדיקה (מסד PGlite בזיכרון, בלי התחברות — משתמש הפיתוח),
// והדפדפן הוא Edge / Chrome שכבר מותקן (Playwright channel) — בלי הורדת דפדפן.
// הנתונים נזרעים דרך הדף עצמו (הדף מייבא את ה־API דרך Vite, כמו המסכים), והבדיקות קוראות את המסד ישירות מהשרת.
// xAI ושאר השירותים החיצוניים מזויפים כאן: אף בקשה לא יוצאת מהמחשב.
import fs from "node:fs";

export const PORT = Number(process.env.E2E_PORT || 8098);
export const BASE = `http://localhost:${PORT}`;

/** הזמנת 660080 של לקוח א (כמו בבדיקת מייל מול מסך): מה שקורא ה־AI מחזיר לקובץ */
export const CUSTA_REPLY = JSON.stringify({
  customer: "לקוח א בע\"מ",
  taxId: "519000061",
  phone: "04-0000004",
  orderNo: "660080",
  reference: "301206",
  lines: [
    { itemCode: "67066002", productName: "", details: "PO2639005900", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" },
    { itemCode: "67066003", productName: "", details: "PO2639005900", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" },
  ],
  text: "",
});

/** fetch מזויף לשירותים חיצוניים: xAI בזרימה מחזיר את ההזמנה; כל השאר (מיון הערות, רשם החברות...) — לא זמין */
function fakeOutside(realFetch) {
  return async (url, init) => {
    const href = String(url instanceof Request ? url.url : url);
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(href)) return realFetch(url, init);
    // ה־Gateway בלי קרדיט (globalThis.__nativGatewayRefuses__): 402 כמו באתר — הזיהוי מתמונה עובר למודל הגיבוי של xAI
    if (href.includes("ai-gateway") && globalThis.__nativGatewayRefuses__)
      return new Response(JSON.stringify({ error: { message: "A positive credit balance is required for all requests" } }), { status: 402 });
    const streaming = href.includes("api.x.ai") && String(init?.body ?? "").includes('"stream":true');
    // הצעה מתמונות של קופסה (סידור סכינים): תשובה מוכנה שהבדיקה קובעת (globalThis.__nativPhotoReply__)
    if (!streaming && href.includes("api.x.ai") && String(init?.body ?? "").includes("unfolded (flat)") && globalThis.__nativPhotoReply__) {
      return new Response(JSON.stringify({ model: "grok-4.5", choices: [{ message: { content: JSON.stringify(globalThis.__nativPhotoReply__) } }] }), { status: 200 });
    }
    if (!streaming) return new Response("{}", { status: 503 });
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < CUSTA_REPLY.length; i += 60) {
            c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: CUSTA_REPLY.slice(i, i + 60) } }] })}\n\n`));
          }
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  };
}

/** השרת והדפדפן. מחזיר: page, sql (המסד של השרת), call (קריאה ל־API מהדף), close */
export async function startApp() {
  process.env.VITE_AUTH_ENABLED = "false";
  process.env.PLANT_SIGNUP = "open";
  // שחרור מכונה בהפסקה ובסוף יום (api/machine-break.ts) תלוי בשעה: כבוי בבדיקות, כדי ששאלה ב־13:00 / 17:00 לא תעצור בדיקה אחרת. הבדיקות שלו מדליקות
  process.env.MACHINE_BREAKS ||= "off";
  delete process.env.DATABASE_URL;
  process.env.XAI_API_KEY = "e2e-fake-key";
  // ישירות ל־xAI המזויף — לא ל־Gateway, גם אם ב־.env.local יש אסימון OIDC (ריק = לא נטען מהקובץ)
  process.env.AI_GATEWAY_API_KEY = "";
  process.env.VERCEL_OIDC_TOKEN = "";
  delete process.env.RESEND_API_KEY;
  // מייל לא יוצא מבדיקת דפדפן: נאסף כאן (send.server)
  globalThis.__nativMailSink__ = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeOutside(realFetch);
  const { createServer } = await import("vite");
  const { chromium } = await import("playwright");
  // E2E_VITE_CACHE: מטמון Vite משלו — כש־node_modules הוא קישור לתיקייה של עותק אחר (worktree), שלא ייגע במטמון של שרת אחר שרץ
  const server = await createServer({ root: process.cwd(), ...(process.env.E2E_VITE_CACHE ? { cacheDir: process.env.E2E_VITE_CACHE } : {}), server: { port: PORT, strictPort: true, host: "localhost" },
    // the native canvas binding (server-only, PDF pictures) breaks the dependency scan on Linux: never pre-bundled for the browser
    optimizeDeps: { exclude: ["@napi-rs/canvas"] }, logLevel: "warn" });
  await server.listen();
  const channel = process.env.E2E_BROWSER || (fs.existsSync("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe") ? "msedge" : "chrome");
  // פסי גלילה אמיתיים (כמו במחשב של המשתמש) — בלי זה פס הגלילה לא תופס מקום ולא רואים את הקפיצה כשהוא מופיע
  const browser = await chromium.launch({ channel, headless: process.env.E2E_HEADED ? false : true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  // הדפדפן לא יוצא מהמחשב (גופנים וכו׳)
  await context.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 180_000 });
  const db = await server.ssrLoadModule("/src/lib/db.ts");
  const sql = await db.getSql();
  /** קריאה לפונקציית שרת מתוך הדף (כמו מסך), בשם המשתמש של הדף */
  async function call(module, fn, data) {
    const res = await page.evaluate(
      async ([m, f, d]) => {
        const mod = await import(m);
        return mod[f]({ data: d });
      },
      [module, fn, data],
    );
    if (res && typeof res === "object" && "ok" in res && !res.ok) throw new Error(`${fn}: ${res.error}`);
    return res && typeof res === "object" && "ok" in res ? res.data : res;
  }
  return {
    page,
    sql,
    call,
    /** מודול של השרת (אותו מופע שהשרת משתמש בו) — למשל שליחת מייל מדומה */
    load: (path) => server.ssrLoadModule(path),
    async close() {
      await browser.close();
      await server.close();
      globalThis.fetch = realFetch;
    },
  };
}
