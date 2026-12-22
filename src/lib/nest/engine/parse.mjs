// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Extracts stroked vector paths (with color, width, dash) from page 1 of a PDF, in mm,
// with origin at the page's top-left corner and y pointing down.
import { mul, apply, MM_PER_PT, flatten, pathLength } from './geom.mjs';

// pdf.js warns at load time about optional canvas support we don't need (no rendering here)
const pdfjs = await (async () => {
  const warn = console.warn, log = console.log;
  console.warn = console.log = () => {};
  try { return await import('pdfjs-dist/legacy/build/pdf.mjs'); } finally { console.warn = warn; console.log = log; }
})();
const OPS = pdfjs.OPS;
const STROKE_OPS = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const CLOSE_OPS = new Set([OPS.closeStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const FILL_OPS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

// a customer PDF rarely has more pages than this; a long document is read up to here
export const MAX_PAGES = 20;

const loadDoc = (bytes) => pdfjs.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 }).promise;

// opts.scale: drawing scale correction (2 = the drawing is printed at half size), applied to everything read
export async function parsePdf(bytes, pageNo = 1, opts = {}) {
  return parsePage(await loadDoc(bytes), pageNo, opts);
}

// Every page of the document (up to MAX_PAGES), each parsed on its own. scales: { [pageNo]: scale, '*': all pages }
export async function parsePdfPages(bytes, { scales = {}, maxPages = MAX_PAGES } = {}) {
  const doc = await loadDoc(bytes);
  const pages = [];
  for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) pages.push(await parsePage(doc, n, { scale: scales[n] ?? scales['*'] }));
  return { pages, numPages: doc.numPages };
}

async function parsePage(doc, pageNo, { scale = 1 } = {}) {
  const page = await doc.getPage(pageNo);
  const ol = await page.getOperatorList();
  const [vx0, vy0, vx1, vy1] = page.view;
  const s = +scale > 0 ? +scale : 1;
  // user space (pt) -> page mm, top-left origin (times the scale correction)
  const toMm = [MM_PER_PT * s, 0, 0, -MM_PER_PT * s, -vx0 * MM_PER_PT * s, vy1 * MM_PER_PT * s];

  let st = { ctm: [1, 0, 0, 1, 0, 0], stroke: '#000000', fill: '#000000', width: 1, dash: null };
  const fillUse = {}; // color -> number of filled paths (artwork usage)
  const stack = [];
  const paths = [];
  let fillCount = 0, imageCount = 0, shadingCount = 0, textCount = 0;

  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    switch (fn) {
      case OPS.save: stack.push({ ...st }); break;
      case OPS.restore: if (stack.length) st = stack.pop(); break;
      case OPS.transform: st.ctm = mul(a, st.ctm); break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...st });
        if (a[0]) st.ctm = mul(a[0], st.ctm);
        break;
      case OPS.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
      case OPS.setStrokeRGBColor: st.stroke = typeof a[0] === 'string' ? a[0] : rgbHex(a); break;
      case OPS.setFillRGBColor: st.fill = typeof a[0] === 'string' ? a[0] : rgbHex(a); break;
      case OPS.setFillGray: st.fill = typeof a[0] === 'string' ? a[0] : rgbHex([a[0] * 255, a[0] * 255, a[0] * 255]); break;
      case OPS.setStrokeGray: st.stroke = typeof a[0] === 'string' ? a[0] : rgbHex([a[0] * 255, a[0] * 255, a[0] * 255]); break;
      case OPS.setLineWidth: st.width = a[0]; break;
      case OPS.setDash: st.dash = a[0] && a[0].length ? Array.from(a[0]) : null; break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: imageCount++; break;
      case OPS.shadingFill: shadingCount++; break;
      case OPS.showText: textCount++; break;
      case OPS.constructPath: {
        const paintOp = a[0];
        if (FILL_OPS.has(paintOp)) { fillCount++; const fc = st.fill.toLowerCase(); fillUse[fc] = (fillUse[fc] || 0) + 1; }
        if (!STROKE_OPS.has(paintOp)) break;
        const data = a[1] && a[1][0];
        if (!data) break;
        const m = mul(st.ctm, toMm);
        const cmds = decodePath(data, m);
        if (CLOSE_OPS.has(paintOp)) cmds.push(['Z']);
        if (cmds.length < 2) break;
        // effective line width in mm (approximate under uniform scale)
        const scale = Math.sqrt(Math.abs(st.ctm[0] * st.ctm[3] - st.ctm[1] * st.ctm[2]));
        paths.push({ id: paths.length, color: st.stroke.toLowerCase(), width: st.width * scale * MM_PER_PT * s, dashed: !!st.dash, cmds });
        break;
      }
    }
  }

  for (const p of paths) {
    p.segs = flatten(p.cmds, 0.05);
    p.length = p.segs.reduce((s, g) => s + Math.hypot(g[2] - g[0], g[3] - g[1]), 0);
  }
  splitSharedColors(paths, fillUse);

  const colors = summarizeColors(paths);
  return {
    page: { number: pageNo, scale: s, view: page.view, wMm: (vx1 - vx0) * MM_PER_PT * s, hMm: (vy1 - vy0) * MM_PER_PT * s, toMm },
    paths, colors, fillUse,
    artwork: { fills: fillCount, images: imageCount, shadings: shadingCount, texts: textCount },
    numbers: await readNumbers(page, toMm),
  };
}

// Numbers printed on the page as text (dimension labels): value, centre and reading direction in page mm.
// Labels converted to outlines are paths, not text, and are not seen here.
async function readNumbers(page, toMm) {
  let items = [];
  try { items = (await page.getTextContent()).items; } catch { return []; }
  const k = Math.hypot(toMm[0], toMm[1]); // mm per pt
  const out = [];
  for (const it of items) {
    const str = String(it.str || '').trim();
    if (!/^\d{1,4}(?:[.,]\d{1,3})?$/.test(str)) continue;
    const [a, b, c, d, e, f] = it.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || 1;
    const L = Math.hypot(a, b) || 1;
    // text x-axis in page mm (y down), and its "up" side
    let ux = toMm[0] * a / L + toMm[2] * b / L, uy = toMm[1] * a / L + toMm[3] * b / L;
    const ul = Math.hypot(ux, uy) || 1;
    ux /= ul; uy /= ul;
    const vx = uy, vy = -ux;
    const [x0, y0] = apply(toMm, e, f);
    const w = (it.width || 0) * k, h = (it.height || size) * k;
    out.push({ value: parseFloat(str.replace(',', '.')), x: x0 + ux * w / 2 + vx * h / 2, y: y0 + uy * w / 2 + vy * h / 2, ux, uy, w, h });
  }
  return out;
}

function decodePath(data, m) {
  const cmds = [];
  for (let j = 0; j < data.length;) {
    const op = data[j++];
    if (op === 0 || op === 1) {
      const [x, y] = apply(m, data[j], data[j + 1]); j += 2;
      cmds.push([op === 0 ? 'M' : 'L', x, y]);
    } else if (op === 2) {
      const p1 = apply(m, data[j], data[j + 1]), p2 = apply(m, data[j + 2], data[j + 3]), p3 = apply(m, data[j + 4], data[j + 5]);
      j += 6;
      cmds.push(['C', ...p1, ...p2, ...p3]);
    } else if (op === 3) {
      // quadratic -> cubic
      const prev = lastPoint(cmds);
      const q = apply(m, data[j], data[j + 1]), p = apply(m, data[j + 2], data[j + 3]); j += 4;
      const c1 = [prev[0] + (2 / 3) * (q[0] - prev[0]), prev[1] + (2 / 3) * (q[1] - prev[1])];
      const c2 = [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])];
      cmds.push(['C', ...c1, ...c2, ...p]);
    } else if (op === 4) {
      cmds.push(['Z']);
    } else {
      break; // unknown op, stop decoding this path
    }
  }
  return cmds;
}

function lastPoint(cmds) {
  for (let i = cmds.length - 1; i >= 0; i--) {
    const c = cmds[i];
    if (c[0] !== 'Z') return [c[c.length - 2], c[c.length - 1]];
  }
  return [0, 0];
}

function rgbHex(a) {
  return '#' + a.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

// A die line drawn in the artwork's own colour (Illustrator's plain black K100 = #1d1d1b is the usual
// case) can't be told apart from text and table rules by colour. When a stroke colour is also used by
// many fills and comes in several stroke widths, each width becomes its own colour key, e.g.
// '#1d1d1b@0.35', so role detection (and the user) can pick the die width alone.
function splitSharedColors(paths, fillUse) {
  const by = new Map();
  for (const p of paths) { if (!by.has(p.color)) by.set(p.color, []); by.get(p.color).push(p); }
  for (const [color, ps] of by) {
    if ((fillUse[color] || 0) < 10) continue;
    // width classes: widths within 10% of each other are one class
    const ws = [...new Set(ps.map((p) => Math.round(p.width * 100) / 100))].sort((a, b) => a - b);
    const classes = [];
    for (const w of ws) { const c = classes.at(-1); if (c && w <= c[0] * 1.1 + 0.005) c.push(w); else classes.push([w]); }
    if (classes.length < 2) continue;
    for (const p of ps) {
      const w = Math.round(p.width * 100) / 100, c = classes.find((k) => k.includes(w));
      p.color = `${color}@${c[0].toFixed(2)}`;
    }
  }
}

function summarizeColors(paths) {
  const by = new Map();
  for (const p of paths) {
    let c = by.get(p.color);
    if (!c) by.set(p.color, (c = { color: p.color, paths: 0, length: 0, dashed: 0, widths: new Set() }));
    c.paths++;
    c.length += p.length;
    if (p.dashed) c.dashed++;
    c.widths.add(Math.round(p.width * 100) / 100);
  }
  return [...by.values()]
    .map((c) => ({ ...c, length: Math.round(c.length), widths: [...c.widths].sort((a, b) => a - b) }))
    .sort((a, b) => b.length - a.length);
}

export { pathLength };
