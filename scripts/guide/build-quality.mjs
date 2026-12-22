// בונה את ספר האיכות (הבעלים 16.12.2026: "ספר איכות … תסקיר שלם שמכין למבדק מכון התקנים"): מקור אחד, scripts/guide/quality/*.html
// (לפי סדר שמות הקבצים), באותו מראה של מדריכי מרכז ההדרכה (guide.css). כותב public/guide/quality.html + quality.pdf,
// ואת רשימת הפרקים ל־src/lib/mes/rules/quality-book.json (rules/learn.ts קורא אותה).
// בלי שרת האתר: הדפדפן מקבל את הקבצים מ־public ישירות. הרצה (מתיקיית app): node scripts/guide/build-quality.mjs
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const NAME = "ספר האיכות";
const SRC = "scripts/guide/quality";
const OUT_HTML = "public/guide/quality.html";
const OUT_PDF = "public/guide/quality.pdf";
const MANIFEST = "src/lib/mes/rules/quality-book.json";
const BASE = "http://book.local";

const css = fs.readFileSync("scripts/guide/guide.css", "utf8");
const extra = `
/* ספר האיכות: מה רשום באתר, בטופס, או מתוכנן לאתר; זרימת התהליך; תוויות מצב */
.st { display: inline-block; padding: 0 8px; border-radius: 99px; font-size: 12.5px; line-height: 1.7; font-weight: 800; white-space: nowrap; vertical-align: 1px; }
.st.site { background: var(--green-tint); color: var(--green); }
.st.form { background: var(--gold-tint); color: var(--gold-ink); }
.st.dev { background: var(--blue-tint); color: var(--blue); }
.flow { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 12px 0; }
.flow span { padding: 5px 10px; border: 1px solid var(--line); border-radius: 10px; background: #fcfcfd; color: var(--title); font-weight: 700; font-size: 14px; }
.flow i { color: var(--gold-deep); font-style: normal; font-weight: 900; }
.tag { display: inline-block; padding: 1px 10px; border-radius: 8px; font-weight: 800; white-space: nowrap; }
.tag.green { background: #1b7a4b; color: #fff; } .tag.yellow { background: #f5c542; color: #3d2f00; }
.tag.red { background: #b42318; color: #fff; } .tag.gray { background: #98a2b3; color: #fff; }
.card-pocket p { margin: 6px 0; }
@media print { .st, .tag, .flow span { -webkit-print-color-adjust: exact; print-color-adjust: exact; } table { break-inside: auto; } tr { break-inside: avoid; } }
`;
const body = fs
  .readdirSync(SRC)
  .filter((f) => f.endsWith(".html"))
  .sort()
  .map((f) => fs.readFileSync(path.join(SRC, f), "utf8"))
  .join("\n");

const doc = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${NAME} · GOLD FLOW</title>
<link rel="icon" href="/favicon.svg">
<style>
${css}${extra}</style>
</head>
<body>
<header class="top">
  <span class="mark">GF</span>
  <b>${NAME}</b><span class="hide-sm" style="color:var(--muted)">· GOLD FLOW</span>
  <span class="sp"></span>
  <a class="btn" href="/learn">← למרכז ההדרכה</a>
  <a class="btn gold" href="/guide/quality.pdf" download>הורדת PDF</a>
</header>
<div class="wrap">
<nav class="toc" aria-label="תוכן עניינים"><h2>תוכן עניינים</h2><ol></ol></nav>
${body}
</div>
</body>
</html>`;

const browser = await chromium.launch();
const page = await browser.newPage();
// הקבצים של האתר (גופנים, סמל) מ־public; העמוד שנבנה — מהזיכרון
let current = doc;
await page.route(`${BASE}/**`, (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === "/guide/quality.html") return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: current });
  const file = path.join("public", decodeURIComponent(url.pathname));
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: "" });
  return route.fulfill({ status: 200, body: fs.readFileSync(file) });
});

await page.emulateMedia({ media: "screen" });
await page.goto(`${BASE}/guide/quality.html`, { waitUntil: "networkidle" });
await page.evaluate(() => {
  // הערות המקור לא נכנסות לספר
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.remove();
  // מספור פרקים ותוכן עניינים
  const toc = document.querySelector("nav.toc ol");
  [...document.querySelectorAll("section.ch")].forEach((sec, i) => {
    sec.querySelector(".num").textContent = String(i + 1);
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#${sec.id}`;
    a.textContent = sec.querySelector("h2").textContent.replace(/^\s*\d+/, "").trim();
    li.append(a);
    toc.append(li);
  });
  // כותרת + מה שאחריה — יחד (לא כותרת לבד בסוף עמוד)
  for (const h of [...document.querySelectorAll("main h3, main h4")]) {
    if (h.parentElement.classList.contains("keep")) continue;
    const next = h.nextElementSibling;
    if (!next || /^H[2-4]$/.test(next.tagName) || next.tagName === "TABLE") continue;
    const k = document.createElement("div");
    k.className = "keep";
    h.before(k);
    k.append(h, next);
  }
  // ראש פרק: הכותרת והפתיח
  for (const sec of document.querySelectorAll("section.ch")) {
    const h = sec.querySelector(":scope > h2");
    const lead = h.nextElementSibling?.classList.contains("lead") ? h.nextElementSibling : null;
    const k = document.createElement("div");
    k.className = "keep";
    h.before(k);
    k.append(h);
    if (lead) k.append(lead);
  }
});
const chapters = await page.evaluate(() =>
  [...document.querySelectorAll("section.ch")].map((s) => ({ id: s.id, title: s.querySelector("h2").textContent.replace(/^\s*\d+/, "").trim() })),
);
const html = "<!doctype html>\n" + (await page.evaluate(() => document.documentElement.outerHTML)) + "\n";
fs.writeFileSync(OUT_HTML, html);

// ה־PDF מאותו עמוד בדיוק (מהקובץ שנכתב). טבלה ארוכה עוברת עמוד; שורה לא נחתכת
current = html;
await page.goto(`${BASE}/guide/quality.html`, { waitUntil: "networkidle" });
await page.evaluate(async () => {
  await document.fonts.ready;
});
await page.emulateMedia({ media: "print" });
await page.pdf({
  path: OUT_PDF,
  format: "A4",
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: "<span></span>",
  footerTemplate: `<div style="width:100%;font:9px Arial;color:#667085;text-align:center;direction:rtl">${NAME} · QM-001 · מהדורה 1.0 · עמוד <span class="pageNumber"></span> מתוך <span class="totalPages"></span></div>`,
  margin: { top: "14mm", bottom: "16mm", left: "12mm", right: "12mm" },
});
fs.writeFileSync(MANIFEST, JSON.stringify({ name: NAME, chapters }, null, 2) + "\n");
const kb = Math.round(fs.statSync(OUT_PDF).size / 1024);
console.log(`✓ ${NAME} · ${chapters.length} פרקים · PDF ${kb} KB`);
await browser.close();
