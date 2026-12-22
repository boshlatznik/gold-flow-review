#!/usr/bin/env node
// The app icon from the real GOLD FLOW "GF" logo (the owner 2.12): public/favicon.svg, copied to installer/assets/gf-logo.svg (a test keeps
// the two equal), drawn at every size Windows asks for and committed, so the Windows build only copies files:
//   installer/assets/<Name>.scale-<n>.png and .targetsize-<n>[_altform-unplated].png   the MSIX tile, Start menu, taskbar and Store logos
//   host/src/app.ico                                                                    the exe's icon: title bar, taskbar, tray (16–256)
//   node gold-flow-server/installer/make-icons.mjs     (needs Playwright's Chromium; run again only when the logo changes)
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "assets");
const svgFile = join(assets, "gf-logo.svg");
copyFileSync(join(here, "..", "..", "public", "favicon.svg"), svgFile);
const svg = readFileSync(svgFile, "utf8");

/** the MSIX images: [file, width, height, padding share]. Base names without a qualifier stay for tools that read them directly. */
export const IMAGES = [
  ...[100, 125, 150, 200, 400].map((s) => [`Square44x44Logo.scale-${s}.png`, Math.round(44 * s / 100), Math.round(44 * s / 100), 0]),
  ...[16, 24, 32, 48, 256].flatMap((t) => [[`Square44x44Logo.targetsize-${t}.png`, t, t, 0], [`Square44x44Logo.targetsize-${t}_altform-unplated.png`, t, t, 0]]),
  ...[100, 200, 400].map((s) => [`Square150x150Logo.scale-${s}.png`, 150 * s / 100, 150 * s / 100, 0.18]),
  ...[100, 200, 400].map((s) => [`StoreLogo.scale-${s}.png`, 50 * s / 100, 50 * s / 100, 0]),
  ["Square44x44Logo.png", 44, 44, 0],
  ["Square150x150Logo.png", 150, 150, 0.18],
  ["StoreLogo.png", 50, 50, 0],
];
export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

const { chromium } = await import("playwright");
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const draw = async (w, h, pad) => {
  await page.setViewportSize({ width: w, height: h });
  const side = Math.round(Math.min(w, h) * (1 - 2 * pad));
  await page.setContent(`<html><body style="margin:0;width:${w}px;height:${h}px;display:grid;place-items:center;background:transparent">
    <div style="width:${side}px;height:${side}px">${svg.replace("<svg ", `<svg width="${side}" height="${side}" `)}</div></body></html>`);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
};
for (const [file, w, h, pad] of IMAGES) writeFileSync(join(assets, file), await draw(w, h, pad));

// ICO with PNG entries (Windows Vista and later read them at every size)
const pngs = [];
for (const s of ICO_SIZES) pngs.push(await draw(s, s, 0));
await browser.close();
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
const dir = Buffer.alloc(16 * pngs.length);
let offset = 6 + dir.length;
pngs.forEach((png, i) => {
  const s = ICO_SIZES[i];
  const e = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, e);
  dir.writeUInt8(s >= 256 ? 0 : s, e + 1);
  dir.writeUInt8(0, e + 2);
  dir.writeUInt8(0, e + 3);
  dir.writeUInt16LE(1, e + 4);
  dir.writeUInt16LE(32, e + 6);
  dir.writeUInt32LE(png.length, e + 8);
  dir.writeUInt32LE(offset, e + 12);
  offset += png.length;
});
writeFileSync(join(here, "..", "host", "src", "app.ico"), Buffer.concat([header, dir, ...pngs]));
console.log(`${IMAGES.length} images in installer/assets, host/src/app.ico with ${ICO_SIZES.length} sizes`);
