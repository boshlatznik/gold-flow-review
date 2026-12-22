// הדפסה מהדפדפן (the owner 9.12): PDF אמיתי של Chromium (print media) לגיליון 8 בדף, לגליל 100×70 ולגיליון 24 (70×37),
// עם תוויות המיכל של האתר (BoxLabelSheet) ועיצוב האתר. כל דף מצויר ל־PNG (pdf.js), ובודקים:
//   - מספר הדפים וגודל הדף (A4 / 100×70 מ״מ);
//   - כל תווית בתוך התא שלה: אין דיו בתאים שלפני "להתחיל מתווית", ואין דיו על קווי הגבול בין התאים;
//   - ה־QR נקרא (zxing) ושווה לתוכן שהודפס, גם ב־70×37.
// הרצה: node _test/e2e/browser-print-pdf.mjs  (בונה את דף הבדיקה ב־vite, מגיש אותו מקומית, ושומר PNG ב־_test/.out/browser-print-shots)
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { chromium } from "playwright";
import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

const here = fileURLToPath(new URL(".", import.meta.url));
const out = join(here, "../.out/browser-print");
const shots = join(here, "../.out/browser-print-shots");
const wasm = fileURLToPath(new URL("../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm", import.meta.url));
prepareZXingModule({ overrides: { wasmBinary: await readFile(wasm) } });

const DPI = 300;
const PX = DPI / 25.4;

async function serve() {
  await build({ configFile: join(here, "browser-print/vite.config.mjs") });
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const server = createServer(async (req, res) => {
    try {
      const path = join(out, decodeURIComponent((req.url ?? "/").split("?")[0]).replace(/\/$/, "/index.html"));
      const body = await readFile(path);
      res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

async function pdfOf(page, kind, layout, start, count) {
  await page.reload();
  await page.waitForFunction(() => typeof window.gfBuild === "function");
  const pages = await page.evaluate(([k, l, s, c]) => window.gfBuild(k, l, s, c), [kind, layout, start, count]);
  await page.emulateMedia({ media: "print" });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  return { pages, pdf };
}

async function testPdf(page, kind, layout) {
  await page.reload();
  await page.waitForFunction(() => typeof window.gfTest === "function");
  await page.evaluate(([k, l]) => window.gfTest(k, l), [kind, layout]);
  await page.emulateMedia({ media: "print" });
  return page.pdf({ preferCSSPageSize: true, printBackground: true });
}

/** העמודה השמאלית ביותר עם דיו במלבן (מ״מ מקצה הדף) */
function leftInk(ctx, x, y, w, h) {
  const img = ctx.getImageData(Math.round(x * PX), Math.round(y * PX), Math.round(w * PX), Math.round(h * PX));
  for (let col = 0; col < img.width; col++)
    for (let row = 0; row < img.height; row++) {
      const i = (row * img.width + col) * 4;
      if (img.data[i + 3] > 128 && img.data[i] < 128) return x + col / PX;
    }
  return null;
}

async function render(pdf, n) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, useSystemFonts: true }).promise;
  const p = await doc.getPage(n);
  const view = p.getViewport({ scale: DPI / 72 });
  const canvas = createCanvas(Math.ceil(view.width), Math.ceil(view.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await p.render({ canvasContext: ctx, viewport: view }).promise;
  const pt = p.getViewport({ scale: 1 });
  return { doc, canvas, ctx, mm: { w: (pt.width / 72) * 25.4, h: (pt.height / 72) * 25.4 } };
}

/** כמה פיקסלים כהים במלבן (מ״מ) */
function ink(ctx, x, y, w, h) {
  const img = ctx.getImageData(Math.round(x * PX), Math.round(y * PX), Math.max(1, Math.round(w * PX)), Math.max(1, Math.round(h * PX)));
  let n = 0;
  for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3] > 128 && img.data[i] < 128 && img.data[i + 1] < 128 && img.data[i + 2] < 128) n++;
  return n;
}

async function qrIn(ctx, x, y, w, h) {
  const img = ctx.getImageData(Math.round(x * PX), Math.round(y * PX), Math.round(w * PX), Math.round(h * PX));
  const found = await readBarcodes({ data: img.data, width: img.width, height: img.height, colorSpace: "srgb" }, { formats: ["QRCode"], tryHarder: true });
  return found.map((r) => r.text);
}

test("browser printing: 8-up A4 sheet from label 5, a 100×70 roll label and a 24-up 70×37 sheet — the label sits in its cell and the QR decodes", async () => {
  await mkdir(shots, { recursive: true });
  const { server, url } = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForFunction(() => typeof window.gfBuild === "function");
    const codes = await page.evaluate(() => window.gfCodes);

    // 8 בדף, 21 תוויות מתווית 5: 4 + 8 + 8 + 1 דפים
    const sheet = await pdfOf(page, "a4-label-sheet", { sheet: { preset: "8" } }, 5, 21);
    assert.equal(sheet.pages, 4);
    const first = await render(sheet.pdf, 1);
    assert.equal(first.doc.numPages, 4, "the PDF has the 4 pages");
    assert.ok(Math.abs(first.mm.w - 210) < 0.5 && Math.abs(first.mm.h - 297) < 0.5, `A4: ${first.mm.w}×${first.mm.h}`);
    await writeFile(join(shots, "sheet-8up-start5.png"), first.canvas.toBuffer("image/png"));
    const cell = (n) => ({ x: ((n - 1) % 2) * 105, y: 8.5 + Math.floor((n - 1) / 2) * 70, w: 105, h: 70 });
    for (const n of [1, 2, 3, 4]) {
      const c = cell(n);
      assert.equal(ink(first.ctx, c.x, c.y, c.w, c.h), 0, `cell ${n} is left empty (already used on the sheet)`);
    }
    for (const n of [5, 6, 7, 8]) {
      const c = cell(n);
      assert.ok(ink(first.ctx, c.x + 2, c.y + 2, c.w - 4, c.h - 4) > 5000, `cell ${n} has its label`);
      // שוליים של 1 מ״מ בקצה כל תא נשארים לבנים: התווית לא חוצה לתא השכן
      assert.equal(ink(first.ctx, c.x, c.y, 1, c.h), 0, `cell ${n}: left edge clear`);
      assert.equal(ink(first.ctx, c.x + c.w - 1, c.y, 1, c.h), 0, `cell ${n}: right edge clear`);
      assert.equal(ink(first.ctx, c.x, c.y, c.w, 1), 0, `cell ${n}: top edge clear`);
      assert.equal(ink(first.ctx, c.x, c.y + c.h - 1, c.w, 1), 0, `cell ${n}: bottom edge clear`);
    }
    const qr5 = await qrIn(first.ctx, cell(5).x, cell(5).y, 105, 70);
    assert.deepEqual(qr5, [codes[0]], "cell 5 holds the first label, and its QR decodes");
    const last = await render(sheet.pdf, 4);
    assert.equal(ink(last.ctx, cell(2).x, cell(2).y, 105, 70), 0, "the last page has one label");
    assert.deepEqual(await qrIn(last.ctx, cell(1).x, cell(1).y, 105, 70), [codes[20]]);

    // גליל 100×70: דף בגודל התווית
    const roll = await pdfOf(page, "browser-roll", { roll: { preset: "100x70" } }, 1, 3);
    assert.equal(roll.pages, 3);
    const r1 = await render(roll.pdf, 1);
    assert.equal(r1.doc.numPages, 3);
    assert.ok(Math.abs(r1.mm.w - 100) < 0.5 && Math.abs(r1.mm.h - 70) < 0.5, `roll page: ${r1.mm.w}×${r1.mm.h}`);
    await writeFile(join(shots, "roll-100x70.png"), r1.canvas.toBuffer("image/png"));
    assert.ok(ink(r1.ctx, 2, 2, 96, 66) > 5000, "the label is on the page");
    assert.equal(ink(r1.ctx, 0, 0, 100, 1) + ink(r1.ctx, 0, 69, 100, 1), 0, "top and bottom edge clear");
    assert.deepEqual(await qrIn(r1.ctx, 0, 0, 100, 70), [codes[0]]);

    // 24 בדף, 70×37: הגודל הקטן — ה־QR עדיין נקרא
    const small = await pdfOf(page, "a4-label-sheet", { sheet: { preset: "24" } }, 1, 21);
    const s1 = await render(small.pdf, 1);
    await writeFile(join(shots, "sheet-24up.png"), s1.canvas.toBuffer("image/png"));
    for (const n of [1, 12, 21]) {
      const x = ((n - 1) % 3) * 70;
      const y = 0.5 + Math.floor((n - 1) / 3) * 37;
      assert.deepEqual(await qrIn(s1.ctx, x, y, 70, 37), [codes[n - 1]], `70×37 cell ${n} decodes`);
    }

    // כיול: הזזה של 5 מ״מ ימינה ו־2 למטה מזיזה את התווית בדיוק בזה על הנייר, וה־QR עדיין נקרא
    const plain = await render((await pdfOf(page, "a4-label-sheet", { sheet: { preset: "8" } }, 1, 1)).pdf, 1);
    const moved = await render((await pdfOf(page, "a4-label-sheet", { sheet: { preset: "8" }, calib: { dx: 5, dy: 2, scale: 100, gx: 0, gy: 0 } }, 1, 1)).pdf, 1);
    const a = leftInk(plain.ctx, 0, 8.5, 105, 70);
    const b = leftInk(moved.ctx, 0, 8.5, 105, 72);
    assert.ok(a !== null && b !== null && Math.abs(b - a - 5) < 0.3, `calibrated 5 mm right: ${a} → ${b}`);
    assert.deepEqual(await qrIn(moved.ctx, 5, 10.5, 105, 70), [codes[0]]);

    // Brother DK-22205 62 מ״מ רציף: הדף בגודל התווית של היום, 120×62
    const dk = await pdfOf(page, "browser-roll", { roll: { preset: "dk62", w: 120, h: 62, continuous: true } }, 1, 1);
    const d1 = await render(dk.pdf, 1);
    assert.ok(Math.abs(d1.mm.w - 120) < 0.5 && Math.abs(d1.mm.h - 62) < 0.5, `dk62 page: ${d1.mm.w}×${d1.mm.h}`);
    assert.deepEqual(await qrIn(d1.ctx, 0, 0, 120, 62), [codes[0]]);

    // דף הניסיון של גיליון 8: מסגרת לכל תא עם צלב בפינה, סרגל, וברקוד לדוגמה בתא 1
    const tp = await render(await testPdf(page, "a4-label-sheet", { sheet: { preset: "8" } }), 1);
    await writeFile(join(shots, "test-page-8up.png"), tp.canvas.toBuffer("image/png"));
    assert.ok(ink(tp.ctx, 104, 7.5, 2, 2) > 20, "a cross at the corner of cells 1/2");
    assert.ok(ink(tp.ctx, 0, 0, 210, 2) > 200, "a ruler along the top edge");
    assert.deepEqual(await qrIn(tp.ctx, 0, 8.5, 105, 70), ["GOLD FLOW TEST 210x297"]);
  } finally {
    await browser.close();
    server.close();
  }
});
