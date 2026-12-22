// בונה את מדריכי המנהלים (משתמש, 16.10.2026): מדריך לכל סוג מנהל מתוך מקור אחד (master.html, מסומן data-for).
// לכל תפקיד: public/guide/<role>.html + <role>.pdf. כותרת לא נשארת לבד בסוף עמוד (נעטפת עם מה שאחריה ב־.keep).
// הרצה (מתיקיית app): E2E_PORT=8099 node scripts/guide/build.mjs [role...]
import fs from "node:fs";
import { BASE, startApp } from "../../_test/e2e/harness.mjs";
import { GUIDES } from "./guides.mjs";

const only = process.argv.slice(2);
const css = fs.readFileSync("scripts/guide/guide.css", "utf8");
const master = fs.readFileSync("scripts/guide/master.html", "utf8");

const doc = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>מדריך · GOLD FLOW</title>
<link rel="icon" href="/favicon.svg">
<style>
${css}</style>
</head>
<body>
<header class="top">
  <span class="mark">GF</span>
  <b data-slot="guide-name"></b><span class="hide-sm" style="color:var(--muted)">· GOLD FLOW</span>
  <span class="sp"></span>
  <a class="btn" href="/learn">← למרכז ההדרכה</a>
  <a class="btn gold" data-slot="pdf" download>הורדת PDF</a>
</header>
<div class="wrap">
<nav class="toc" aria-label="תוכן עניינים"><h2>תוכן עניינים</h2><ol></ol></nav>
${master}
</div>
</body>
</html>`;

// רשימת המדריכים והפרקים — למרכז ההדרכה (rules/learn.ts קורא אותה)
const MANIFEST = "src/lib/mes/rules/guides.json";
const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : {};
const app = await startApp();
const { page } = app;
await page.route(`${BASE}/guide/__build.html`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: doc }));

for (const g of GUIDES) {
  if (only.length && !only.includes(g.role)) continue;
  await page.emulateMedia({ media: "screen" });
  await page.goto(`${BASE}/guide/__build.html`, { waitUntil: "networkidle" });
  await page.evaluate(
    ({ role, name, pdf }) => {
      // רק מה שמסומן לתפקיד (בלי סימון = לכולם)
      for (const el of [...document.querySelectorAll("[data-for]")]) if (!el.getAttribute("data-for").split(/\s+/).includes(role)) el.remove();
      for (const el of document.querySelectorAll("[data-for]")) el.removeAttribute("data-for");
      // הערות המקור (data-for וכו׳) לא נכנסות למדריך
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
      const comments = [];
      while (walker.nextNode()) comments.push(walker.currentNode);
      for (const c of comments) c.remove();
      for (const el of document.querySelectorAll('[data-slot="guide-name"]')) {
        el.textContent = name;
        el.removeAttribute("data-slot");
      }
      const pdfLink = document.querySelector('[data-slot="pdf"]');
      pdfLink.setAttribute("href", pdf);
      pdfLink.removeAttribute("data-slot");
      document.title = `${name} · GOLD FLOW`;
      // מכלים שהתרוקנו
      for (const el of [...document.querySelectorAll("main div:not(.keep), main ul, main ol, main table")]) if (!el.textContent.trim() && !el.querySelector("img")) el.remove();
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
        if (!next || /^H[2-4]$/.test(next.tagName)) continue;
        const k = document.createElement("div");
        k.className = "keep";
        h.before(k);
        k.append(h, next);
      }
      // תיבה (טיפ / שימו לב) בסוף פרק — יחד עם מה שלפניה, לא לבד בעמוד חדש
      for (const sec of document.querySelectorAll("section.ch")) {
        const last = sec.lastElementChild;
        const prev = last?.previousElementSibling;
        if (!last || !prev || !last.classList.contains("box")) continue;
        if (prev.classList.contains("keep")) prev.append(last);
        else {
          const k = document.createElement("div");
          k.className = "keep";
          prev.before(k);
          k.append(prev, last);
        }
      }
      // ראש פרק: הכותרת, הפתיח והדבר הראשון בפרק
      for (const sec of document.querySelectorAll("section.ch")) {
        const h = sec.querySelector(":scope > h2");
        const lead = h.nextElementSibling?.classList.contains("lead") ? h.nextElementSibling : null;
        const first = (lead ?? h).nextElementSibling;
        const k = document.createElement("div");
        k.className = "keep";
        h.before(k);
        k.append(h);
        if (lead) k.append(lead);
        if (first) k.append(first);
      }
    },
    { role: g.role, name: g.name, pdf: `/guide/${g.role}.pdf` },
  );
  const chapters = await page.evaluate(() => [...document.querySelectorAll("section.ch")].map((s) => ({ id: s.id, title: s.querySelector("h2").textContent.replace(/^\s*\d+/, "").trim() })));
  const html = "<!doctype html>\n" + (await page.evaluate(() => document.documentElement.outerHTML));
  fs.writeFileSync(`public/guide/${g.role}.html`, html);
  // ה־PDF מאותו עמוד בדיוק (מהקובץ שנכתב)
  await page.goto(`${BASE}/guide/${g.role}.html`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((ok) => (i.onload = i.onerror = ok)))));
  });
  await page.emulateMedia({ media: "print" });
  await page.pdf({
    path: `public/guide/${g.role}.pdf`,
    format: "A4",
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: `<div style="width:100%;font:9px Arial;color:#667085;text-align:center;direction:rtl">GOLD FLOW · ${g.name} · עמוד <span class="pageNumber"></span> מתוך <span class="totalPages"></span></div>`,
    margin: { top: "14mm", bottom: "16mm", left: "12mm", right: "12mm" },
  });
  const kb = Math.round(fs.statSync(`public/guide/${g.role}.pdf`).size / 1024);
  manifest[g.role] = { name: g.name, chapters };
  console.log(`✓ ${g.role} · ${g.name} · ${kb} KB`);
}
fs.writeFileSync(MANIFEST, JSON.stringify(Object.fromEntries(GUIDES.filter((g) => manifest[g.role]).map((g) => [g.role, manifest[g.role]])), null, 2) + "\n");
await app.close();
process.exit(0);
