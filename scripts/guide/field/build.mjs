// בונה את מדריכי השטח (הבעלים 16.12.2026, התוכנית שאושרה) מ־scripts/guide/field/content.mjs:
// • לכל מדריך ולכל שפה שלו: public/guide/<audience>.<lang>.html + .pdf
// • כרטיס תלייה לכל תחנה ולכל שפה: public/guide/card-<center>.<lang>.pdf (A4 אחד, עם QR למדריך המלא)
// • src/lib/mes/rules/field-guides.json — השמות והפרקים, למרכז ההדרכה ולכפתור "איך עושים את זה" (rules/learn.ts)
// [[key]] נפתח לשם הכפתור בספר השפה של האתר (src/lib/i18n/<lang>.ts): מפתח שחסר בעברית עוצר את הבנייה.
// הרצה (מתיקיית האפליקציה): E2E_BROWSER=chromium E2E_PORT=8099 node scripts/guide/field/build.mjs [audience...]
import fs from "node:fs";
import QRCode from "qrcode";
import { BASE, startApp } from "../../../_test/e2e/harness.mjs";
import { CARD_FOOT, CARD_STEPS, CARDS, FIELD } from "./content.mjs";
import { renderCard, renderGuide, labelsFor } from "./render.mjs";

const only = process.argv.slice(2);
const css = fs.readFileSync("scripts/guide/guide.css", "utf8");
const MANIFEST = "src/lib/mes/rules/field-guides.json";
const ORIGIN = "https://gold-mes.vercel.app";

const app = await startApp();
const { page } = app;
// העברית היא המקור (מפה שטוחה, ושמות התחנות מהקטלוג); שאר הספרים: { ui, centers, ... }
const { CENTERS } = await app.load("/src/lib/mes/catalog.ts");
const he = {
  ui: (await app.load("/src/lib/i18n/he.ts")).he,
  centers: Object.fromEntries(CENTERS.map((c) => [c.id, c.name])),
};
const books = { he };
for (const lang of ["en", "th", "hi"])
  books[lang] = (await app.load(`/src/lib/i18n/${lang}.ts`))[lang];

const manifest = fs.existsSync(MANIFEST)
  ? JSON.parse(fs.readFileSync(MANIFEST, "utf8"))
  : {};
let html = "";
await page.route(`${BASE}/guide/__field.html`, (route) =>
  route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: html,
  }),
);

async function pdf(path, footer, dir) {
  await page.goto(`${BASE}/guide/__field.html`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((i) =>
        i.complete ? null : new Promise((ok) => (i.onload = i.onerror = ok)),
      ),
    );
  });
  await page.emulateMedia({ media: "print" });
  await page.pdf({
    path,
    format: "A4",
    printBackground: true,
    displayHeaderFooter: Boolean(footer),
    headerTemplate: "<span></span>",
    footerTemplate: footer
      ? `<div style="width:100%;font:9px Arial;color:#667085;text-align:center;direction:${dir}">${footer} · <span class="pageNumber"></span> / <span class="totalPages"></span></div>`
      : "<span></span>",
    margin: { top: "14mm", bottom: "16mm", left: "12mm", right: "12mm" },
  });
  await page.emulateMedia({ media: "screen" });
}

for (const [aud, g] of Object.entries(FIELD)) {
  if (only.length && !only.includes(aud)) continue;
  manifest[aud] = {};
  for (const lang of g.langs) {
    const L = labelsFor(books, he, lang);
    const imgDir = `public/guide/img/field/${lang}`;
    const img = (name) =>
      name && fs.existsSync(`${imgDir}/${name}.png`)
        ? `img/field/${lang}/${name}.png`
        : null;
    const out = renderGuide({ aud, g, lang, L, css, img });
    html = out.html;
    fs.writeFileSync(`public/guide/${aud}.${lang}.html`, out.html);
    await pdf(
      `public/guide/${aud}.${lang}.pdf`,
      `GOLD FLOW · ${g.name[lang]}`,
      out.dir,
    );
    manifest[aud][lang] = {
      name: g.name[lang],
      hint: g.hint[lang],
      chapters: out.chapters,
    };
    console.log(
      `✓ ${aud}.${lang} · ${out.chapters.length} · ${Math.round(fs.statSync(`public/guide/${aud}.${lang}.pdf`).size / 1024)} KB`,
    );
  }
}

// כרטיסי התלייה — בשפות של מדריך העובד
if (!only.length || only.includes("cards")) {
  for (const lang of FIELD.worker.langs) {
    const L = labelsFor(books, he, lang);
    for (const [center, card] of Object.entries(CARDS)) {
      const url = `${ORIGIN}/guide/worker.${lang}.html#station`;
      const qr = await QRCode.toString(url, {
        type: "svg",
        margin: 0,
        width: 160,
      });
      html = renderCard({
        center,
        card,
        steps: CARD_STEPS,
        foot: CARD_FOOT,
        lang,
        L,
        css,
        qr,
        centerName:
          books[lang].centers?.[center] || he.centers?.[center] || center,
      });
      await pdf(
        `public/guide/card-${center}.${lang}.pdf`,
        "",
        lang === "he" ? "rtl" : "ltr",
      );
    }
    console.log(`✓ cards.${lang}`);
  }
}

const ordered = Object.fromEntries(
  Object.keys(FIELD)
    .filter((a) => manifest[a])
    .map((a) => [a, manifest[a]]),
);
fs.writeFileSync(MANIFEST, JSON.stringify(ordered, null, 2) + "\n");
await app.close();
process.exit(0);
