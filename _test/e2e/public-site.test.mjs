// האתר הציבורי (site/) בדפדפן אמיתי: he ו־en עולים בלי התחברות ובלי עוגיות, כפתור "פתיחת מפעל" מוביל לעמוד ההתחלה,
// אף בקשה לא יוצאת מהמקור של האתר (בלי אנליטיקה, בלי פונטים חיצוניים), ואין גלילה אופקית בטלפון (360 px).
// npm run test:e2e
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { build } from "../../site/build.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8" };

let server;
let origin;
let out;
let browser;

/** שרת סטטי לתיקיית הבנייה, עם הכתובות הנקיות של Vercel (/he → he.html) */
function serve(root) {
  return http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const rel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
    const candidates = pathname === "/" ? ["index.html"] : [`${rel}.html`, path.join(rel, "index.html"), rel];
    const file = candidates.map((c) => path.join(root, c)).find((c) => c.startsWith(root) && fs.existsSync(c) && fs.statSync(c).isFile());
    if (!file) {
      res.writeHead(404, { "content-type": TYPES[".html"] });
      return res.end(fs.readFileSync(path.join(root, "404.html")));
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
}

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "gf-site-e2e-"));
  server = serve(out);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${server.address().port}`;
  // הבנייה אחרי שהפורט ידוע: הכתובות המוחלטות (canonical, hreflang) מצביעות לאותו שרת
  build({ env: { SITE_ORIGIN: origin }, out });
  browser = await chromium.launch({ headless: true, ...(process.env.E2E_BROWSER ? { channel: process.env.E2E_BROWSER } : {}) });
});

after(async () => {
  await browser?.close();
  await new Promise((ok) => server?.close(ok));
  if (out) fs.rmSync(out, { recursive: true, force: true });
});

/** דף בהקשר חדש (בלי עוגיות, בלי התחברות). מחזיר את הדף וכל מה שנשלח ממנו */
async function freshPage(viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, locale: "he-IL" });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  page.on("request", (r) => requests.push(new URL(r.url())));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return { page, requests, errors, close: () => context.close() };
}

const LANGS = [
  { lang: "he", dir: "rtl", cta: "פתיחת מפעל", start: "/he/start" },
  { lang: "en", dir: "ltr", cta: "Open a factory", start: "/en/start" },
];

for (const { lang, dir, cta, start } of LANGS) {
  test(`${lang}: the page opens signed out, with its language and direction, and one heading`, async () => {
    const { page, requests, errors, close } = await freshPage();
    try {
      const response = await page.goto(`${origin}/${lang}`, { waitUntil: "load" });
      assert.equal(response.status(), 200, "no redirect to a sign-in page");
      assert.equal(new URL(page.url()).pathname, `/${lang}`, "the URL stays the locale root");
      assert.equal(await page.locator("html").getAttribute("lang"), lang);
      assert.equal(await page.locator("html").getAttribute("dir"), dir);
      assert.equal(await page.locator("h1").count(), 1);
      assert.ok((await page.locator("h1").first().innerText()).trim().length > 10, "the heading has text");
      assert.deepEqual(errors, [], "no console errors");
      assert.deepEqual(
        requests.filter((u) => u.origin !== origin).map(String),
        [],
        "no request leaves the site: no analytics, no third-party font or script",
      );
      assert.deepEqual(
        requests.filter((u) => u.pathname.startsWith("/api/") || u.pathname.startsWith("/login")).map(String),
        [],
        "a public page makes no call to the app and no sign-in request",
      );
    } finally {
      await close();
    }
  });

  test(`${lang}: the factory CTA leads to the start page, which opens in the same language`, async () => {
    const { page, errors, close } = await freshPage();
    try {
      await page.goto(`${origin}/${lang}`, { waitUntil: "load" });
      const link = page.getByRole("link", { name: cta, exact: true }).first();
      assert.equal(await link.getAttribute("href"), start, "the CTA is a plain link to the start page");
      await link.click();
      await page.waitForURL(`${origin}${start}`);
      assert.equal(await page.locator("html").getAttribute("lang"), lang);
      assert.ok((await page.locator("h1").first().innerText()).trim().length > 5);
      assert.deepEqual(errors, []);
    } finally {
      await close();
    }
  });

  test(`${lang}: at phone width (360 px) there is no horizontal scroll`, async () => {
    const { page, close } = await freshPage({ width: 360, height: 780 });
    try {
      await page.goto(`${origin}/${lang}`, { waitUntil: "load" });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `page is ${overflow}px wider than the screen`);
    } finally {
      await close();
    }
  });
}
