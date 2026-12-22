// בדיקת עשן לגרסה חדשה באתר (בעלים, 23.10: בדיקות Vercel לפני שגרסה עולה). רצה מ־GitHub Actions על כל גרסה
// ש־Vercel בנה (.github/workflows/deployment-checks.yml), ואפשר גם ידנית: node scripts/smoke.mjs https://gold-mes.vercel.app
// מה שהבדיקות המקומיות לא רואות: הגדרה חסרה ב־Vercel, קובץ JS שלא נארז, מסד שלא עונה, מיגרציה שנכשלה.
// אין כאן כניסה למערכת ולא כתיבה למסד — רק דפים ציבוריים, וקריאה אחת (SELECT) עם מפתח סוכן שלא קיים.
//   VERCEL_AUTOMATION_BYPASS_SECRET — אם גרסאות התצוגה ב־Vercel מוגנות בסיסמה
// Vercel שולח את כתובת הגרסה לפעמים בלי https://
const raw = String(process.argv[2] || process.env.SMOKE_URL || "").trim().replace(/\/+$/, "");
const base = raw && !/^https?:\/\//.test(raw) ? `https://${raw}` : raw;
if (!/^https?:\/\/[^/]+/.test(base)) {
  console.error("usage: node scripts/smoke.mjs <deployment url>");
  process.exit(2);
}
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
// בלי x-vercel-set-bypass-cookie: הוא מחזיר הפניה שמציבה עוגייה, fetch לא שומר עוגיות, וההפניה חוזרת עד "fetch failed" (25.10.2026)
const headers = bypass ? { "x-vercel-protection-bypass": bypass } : {};

const failures = [];
const passed = [];
async function check(name, fn) {
  try {
    const note = await fn();
    passed.push(name);
    console.log(`ok    ${name}${note ? ` — ${note}` : ""}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name} — ${error instanceof Error ? error.message : String(error)}`);
  }
}
async function get(path, init = {}) {
  const res = await fetch(`${base}${path}`, { redirect: "follow", ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
  return { res, text: await res.text() };
}
function expect(ok, message) {
  if (!ok) throw new Error(message);
}
// הדף שלנו — לא דף ההתחברות של Vercel (גרסה מוגנת בלי מפתח עוקף מפנה ל־vercel.com ומחזירה 200 עם דף אחר)
const ours = (text) => /<html[^>]*lang="he"[^>]*dir="rtl"/i.test(text) && text.includes("GOLD FLOW");

let shell = "";
await check("כניסה למערכת (/login) — הדף נטען", async () => {
  const { res, text } = await get("/login");
  expect(res.status === 200, `status ${res.status}`);
  if (!ours(text))
    throw new Error(
      new URL(res.url).hostname.endsWith("vercel.com") || /vercel/i.test(text)
        ? "הגרסה מוגנת ב־Vercel (Deployment Protection) — חסר VERCEL_AUTOMATION_BYPASS_SECRET בסודות של GitHub"
        : "not the GOLD FLOW page",
    );
  shell = text;
});
if (!shell) {
  // בלי הדף שלנו אין טעם בשאר — כל תשובה היא של דף ההתחברות של Vercel
  console.log(`\n0 ok · FAILED — ${base}`);
  process.exit(1);
}
await check("דף הבית (/) — בלי שגיאת שרת", async () => {
  const { res } = await get("/");
  expect(res.status < 500, `status ${res.status}`);
  return `status ${res.status}`;
});
await check("קבצי ה־JS וה־CSS של האתר נארזו", async () => {
  const assets = [...new Set([...shell.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|mjs|css))"/g)].map((m) => m[1]))];
  expect(assets.length > 0, "no assets in the page");
  for (const a of assets) {
    const { res } = await get(a);
    expect(res.status === 200, `${a}: ${res.status}`);
  }
  return `${assets.length} קבצים`;
});
await check("דף הסוכן (/p/…) — קישור לא קיים נפתח בלי שגיאת שרת", async () => {
  const { res, text } = await get("/p/smoke-not-a-real-link");
  // דף עצמאי — בשם GoldLetter, לא GOLD FLOW
  expect(res.status === 200 && /<html[^>]*lang="he"[^>]*dir="rtl"/i.test(text) && text.includes("GoldLetter"), `status ${res.status}`);
});
await check("אטלס האריזה (/guide/atlas.html)", async () => {
  const { res, text } = await get("/guide/atlas.html");
  expect(res.status === 200 && text.includes("אטלס"), `status ${res.status}`);
});
await check("שרת ההתחברות עונה (/api/auth/ok)", async () => {
  const { res, text } = await get("/api/auth/ok");
  expect(res.status === 200 && /"ok"\s*:\s*true/.test(text), `status ${res.status}: ${text.slice(0, 80)}`);
});
await check("המסד עונה (סוכן הדפסה עם מפתח שלא קיים → 401, לא 500)", async () => {
  const { res, text } = await get("/api/print-agent/hello", {
    method: "POST",
    headers: { authorization: `Bearer npa_${"0".repeat(48)}`, "content-type": "application/json" },
    body: "{}",
  });
  // 401 עם ההודעה שלנו — השאילתה במסד רצה; 500 — המסד לא עונה
  expect(res.status === 401 && text.includes("מפתח סוכן לא תקף"), `status ${res.status}: ${text.slice(0, 80)}`);
});
await check("כותרות אבטחה בדפים ובקבצים (R5)", async () => {
  const want = {
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": "frame-ancestors 'self'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  };
  // נכשל רק על כותרת חסרה: דף או קובץ שלא נטען נתפס בבדיקה שלו למעלה
  const asset = shell.match(/(?:src|href)="(\/[^"]+\.(?:js|mjs|css))"/)?.[1];
  const paths = ["/login", "/p/smoke-not-a-real-link", "/guide/atlas.html", ...(asset ? [asset] : [])];
  for (const path of paths) {
    const { res } = await get(path);
    for (const [name, value] of Object.entries(want)) expect(res.headers.get(name) === value, `${path}: ${name} = ${res.headers.get(name)}`);
  }
  return `${paths.length} נתיבים`;
});

console.log(`\n${passed.length} ok${failures.length ? ` · ${failures.length} FAILED` : ""} — ${base}`);
process.exit(failures.length ? 1 : 0);
