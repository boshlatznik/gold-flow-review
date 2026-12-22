// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// The blank's own outline, read off the photo's pixels (owner, 26.10.2026: a crash-lock blank photographed on a dark
// glass table came back as "a box from the photo, a type not in the list", drawn as a 6 x 5 grid of panels with a
// circle in every one - the backup model's description, which nothing had checked against the photo itself: "אין קשר
// בין מה שצולם לבין מה שזוהה"). The model's answer is a description; this is a measurement.
//
// A blank stands out from its table by brightness (white board on dark glass), darkness (on a light table) or warmth
// (kraft: red over blue, where glass, grey tiles and white paper are neutral); the feature that parts the photo most
// cleanly is taken. It is split in two (Otsu), then again between the blank's own value and the background just around
// it (a light grey tile beside a white board is background, though lighter than most of the photo). The largest region
// is the blank; the background regions inside it are its holes, slots and windows; its border is the outline. Pen
// marks on the board (handwritten sizes, arrows) are closed over, thin specks stuck to its edge are opened away.
//
// It is not always usable, and then it says so (ok false, why) and the photo goes on as before, by the model alone:
// the blank cut by the frame or a ruler running out of it, a ruler or tape across the blank cutting it in pieces, paper
// or a ruler lying on a kraft blank and hiding part of its outline, a background as light as the board, a printed blank
// of many colours. Owner's photos refused so: the tort on its cutting mat (a ruler and a tape across it), METUKA (a strip
// of paper over its side panel), the lid tray on a light table; W8133's paper strip only touches its side, and it reads.
//
// Pixels only, no model: JPEG by pdf.js' own decoder (already here for PDFs), PNG by zlib; WebP and HEIC are not read
// (ok false). Phone photos come down to about 800 pixels on the long side (a millimetre is about two pixels there).
import zlib from 'node:zlib';
import { label, traceBoundary } from '../raster.mjs';
import { polygonArea, simplifyRing } from '../geom.mjs';

/** the photo comes down to this many pixels on its long side */
export const MAX_SIDE = 800;
/** the checks: the blank's border this many pixels clear of the frame (the opening below already pulls a region cut by the
 *  frame 3 pixels in); the blank's median brightness this much over the background around it (its 90th percentile); its
 *  outline no more ragged than this (its length at 0.8 pixel against its length at 2 pixels: a clean edge, straight or
 *  curved like a pillow box's, is the same length both ways; a blank run together with wood grain or a tiled floor is
 *  not); the blank this share of the photo at least; no second piece of board this share of the blank's size beside it
 *  (a ruler or a tape lying across the blank cuts it in two: the tort's photo on its cutting mat); and on kraft, no light
 *  neutral thing (paper, a steel ruler) inside the blank's hull over this share of it (lying on the blank, it cuts a
 *  notch into its outline: METUKA's photo, a strip of paper over its side panel) */
export const SIL = { margin: 6, contrast: 30, ragged: 1.15, area: 0.03, split: 0.15, cover: 0.005 };
/** the pixels the blank's mask is closed over (pen lines) and then opened by (specks and threads at its edge); the
 *  styles' outlines are measured through the same, in mm (outline-match.mjs) */
export const MORPH = { close: 2, open: 3 };

let jpegImage = null;
async function JpegImage() {
  if (!jpegImage) {
    const m = await import('pdfjs-dist/image_decoders/pdf.image_decoders.mjs');
    m.setVerbosityLevel?.(m.VerbosityLevel?.ERRORS ?? 0); // a photo cut short is our own check's to report, not a console warning
    jpegImage = m.JpegImage;
  }
  return jpegImage;
}

// ---- reading the photo ----

/** PNG -> { w, h, rgb } (8 or 16 bits, grey / RGB / palette, with or without alpha; not interlaced), or null */
function readPng(bytes) {
  const b = Buffer.from(bytes);
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47) return null;
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, palette = null;
  const idat = [];
  while (p + 8 <= b.length) {
    const len = b.readUInt32BE(p), kind = b.toString('latin1', p + 4, p + 8), data = b.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === 'PLTE') palette = data;
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (!w || !h || interlace || ![8, 16].includes(depth) || ![0, 2, 3, 4, 6].includes(type) || (type === 3 && !palette)) return null;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], bpp = (ch * depth) / 8, stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = out.subarray(y * stride, (y + 1) * stride);
    const up = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, u = up ? up[i] : 0, c = up && i >= bpp ? up[i - bpp] : 0;
      let v = src[i];
      if (f === 1) v += a; else if (f === 2) v += u; else if (f === 3) v += (a + u) >> 1;
      else if (f === 4) { const pp = a + u - c, pa = Math.abs(pp - a), pb = Math.abs(pp - u), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      row[i] = v & 255;
    }
  }
  const rgb = new Uint8Array(w * h * 3), at = (i, k) => out[(i * ch + k) * (depth / 8)]; // 16 bits: the high byte
  for (let i = 0; i < w * h; i++) {
    if (type === 3) { const q = out[i] * 3; rgb[i * 3] = palette[q]; rgb[i * 3 + 1] = palette[q + 1]; rgb[i * 3 + 2] = palette[q + 2]; }
    else if (type === 0 || type === 4) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = at(i, 0);
    else for (let k = 0; k < 3; k++) rgb[i * 3 + k] = at(i, k);
  }
  return { w, h, rgb };
}

/** a JPEG's EXIF orientation (1-8; 1 = as stored), from its APP1 segment; 1 when it has none */
export function jpegOrientation(bytes) {
  const b = Buffer.from(bytes.buffer ? bytes.buffer : bytes, bytes.byteOffset || 0, bytes.length);
  let p = 2;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1], len = b.readUInt16BE(p + 2);
    if (marker === 0xda || marker === 0xd9) break; // the image data: no EXIF before it
    if (marker === 0xe1 && b.toString('latin1', p + 4, p + 10) === 'Exif\0\0') {
      const t = p + 10, le = b.toString('latin1', t, t + 2) === 'II';
      const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o)), u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
      const ifd = t + u32(t + 4), n = u16(ifd);
      for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (e + 10 > b.length) break; if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; } }
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}

// the image turned as its EXIF orientation says it is shown (a phone stores a portrait photo on its side, tagged 6):
// the outline, and the die traced from it, then come out the way the owner sees the photo
function oriented(img, o) {
  if (o === 1) return img;
  const { w, h, rgb } = img, swap = o >= 5, W = swap ? h : w, H = swap ? w : h, out = new Uint8Array(W * H * 3);
  // the stored pixel of each shown pixel (x, y)
  const from = {
    2: (x, y) => [w - 1 - x, y], 3: (x, y) => [w - 1 - x, h - 1 - y], 4: (x, y) => [x, h - 1 - y],
    5: (x, y) => [y, x], 6: (x, y) => [y, h - 1 - x], 7: (x, y) => [w - 1 - y, h - 1 - x], 8: (x, y) => [w - 1 - y, x],
  }[o];
  if (!from) return img;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [sx, sy] = from(x, y), i = (sy * w + sx) * 3, k = (y * W + x) * 3;
    out[k] = rgb[i]; out[k + 1] = rgb[i + 1]; out[k + 2] = rgb[i + 2];
  }
  return { w: W, h: H, rgb: out };
}

/** a JPEG or PNG photo -> { w, h, rgb } down to MAX_SIDE on its long side (an average of each block), turned as it is
 *  shown (EXIF), or null */
export async function readImage(bytes, mediaType = '') {
  let img = null, orientation = 1;
  if (/png/i.test(mediaType) || (bytes[0] === 0x89 && bytes[1] === 0x50)) img = readPng(bytes);
  else if (/jpe?g/i.test(mediaType) || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
    const J = await JpegImage(), j = new J();
    j.parse(new Uint8Array(bytes));
    img = { w: j.width, h: j.height, rgb: j.getData({ width: j.width, height: j.height, forceRGB: true }) };
    try { orientation = jpegOrientation(bytes); } catch { orientation = 1; }
  }
  if (!img || !img.w || !img.h) return null;
  const f = Math.max(1, Math.round(Math.max(img.w, img.h) / MAX_SIDE));
  if (f === 1) return oriented(img, orientation);
  const W = Math.floor(img.w / f), H = Math.floor(img.h / f), rgb = new Uint8Array(W * H * 3), n = f * f;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, bl = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) { const i = ((y * f + dy) * img.w + x * f + dx) * 3; r += img.rgb[i]; g += img.rgb[i + 1]; bl += img.rgb[i + 2]; }
    const k = (y * W + x) * 3; rgb[k] = r / n; rgb[k + 1] = g / n; rgb[k + 2] = bl / n;
  }
  return oriented({ w: W, h: H, rgb }, orientation);
}

// ---- the blank ----

function otsu(v) {
  const hist = new Float64Array(256);
  for (const x of v) hist[x]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = -1, T = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = v.length - wB; if (!wF) break;
    sB += t * hist[t];
    const d = sB / wB - (sum - sB) / wF, s = wB * wF * d * d;
    if (s > best) { best = s; T = t; }
  }
  return T;
}

// a square dilation (dil) or erosion of a 0/1 mask, radius r, as two passes
function morph(m, W, H, r, dil) {
  const tmp = new Uint8Array(W * H), out = new Uint8Array(W * H);
  const pass = (src, dst, along) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let v = dil ? 0 : 1;
      for (let d = -r; d <= r; d++) {
        const xx = along ? x + d : x, yy = along ? y : y + d;
        const q = xx < 0 || yy < 0 || xx >= W || yy >= H ? 0 : src[yy * W + xx];
        if (dil ? q : !q) { v = dil ? 1 : 0; break; }
      }
      dst[y * W + x] = v;
    }
  };
  pass(m, tmp, true); pass(tmp, out, false);
  return out;
}

const quantile = (vals, q) => { if (!vals.length) return 0; const s = Float64Array.from(vals).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

// the convex hull of a ring (monotone chain), and whether a point is inside it
function convexHull(P) {
  const pts = P.map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of pts.slice().reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
function insideConvex(hull, x, y) {
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false;
  }
  return true;
}

/** the main direction of a ring's edges (degrees, -45..45) and the share of its length within 4° of it or square to it */
export function squareness(ring) {
  const segs = ring.map((p, i) => { const q = ring[(i + 1) % ring.length]; return { L: Math.hypot(q[0] - p[0], q[1] - p[1]), a: ((Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI % 90 + 90) % 90 }; }).filter((s) => s.L > 0);
  const hist = new Map();
  for (const s of segs) { const k = Math.round(s.a); hist.set(k % 90, (hist.get(k % 90) || 0) + s.L); }
  let ang = 0, top = -1;
  for (const [k, v] of hist) { const near = v + (hist.get((k + 1) % 90) || 0) + (hist.get((k + 89) % 90) || 0); if (near > top) { top = near; ang = k; } }
  const off = (a) => ((a - ang + 45) % 90 + 90) % 90 - 45;
  const total = segs.reduce((t, s) => t + s.L, 0);
  const on = segs.filter((s) => Math.abs(off(s.a)) <= 4);
  const onL = on.reduce((t, s) => t + s.L, 0);
  if (onL) ang += on.reduce((t, s) => t + off(s.a) * s.L, 0) / onL;
  return { angle: ang > 45 ? ang - 90 : ang, straight: total ? onL / total : 0 };
}

/**
 * The photo squared up: the turn, shear and perspective that bring a blank's edges square to each other (a die's edges
 * mostly are: panel sides, flap ends, the glue flap), found on the coarse outline's long edges. A hand-held photo is
 * taken a little from the side: the far side of the blank comes out shorter, and per-axis scaling cannot undo that
 * (the 4° turn and 3% perspective of a test photo left the tort's own outline only 47% on itself). Returns { angle, shear,
 * p: [p1, p2], cx, cy, S }; at() maps a pixel point through it (to pixels of a squared-up photo, centred on cx, cy).
 */
export const SQUARE = { minLen: 0.08, cap: 3, reg: 2 };
export function squareUp(ring, angle0 = 0, { minLen = SQUARE.minLen, cap = SQUARE.cap, reg = SQUARE.reg } = {}) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, S = Math.max(x1 - x0, y1 - y0) / 2 || 1;
  const P = ring.map(([x, y]) => [(x - cx) / S, (y - cy) / S]);
  const edges = P.map((p, i) => [p, P[(i + 1) % P.length]]).filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) >= minLen);
  const total = edges.reduce((t, [a, b]) => t + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  const map = (q, [X, Y]) => {
    const w = 1 + q.p1 * X + q.p2 * Y, u = X / w, v = Y / w;
    const th = (-q.angle * Math.PI) / 180, c = Math.cos(th), sn = Math.sin(th);
    const a = u * c - v * sn, b = u * sn + v * c;
    return [a + q.shear * b, b];
  };
  // the cost: each long edge's miss from the nearest axis, squared, by its length; an edge more than 6° off is a slant of
  // the design (a sloped wall, a chamfer, a gusset) and counts the same whatever the correction
  const cost = (q) => {
    let t = 0;
    for (const [a, b] of edges) {
      const [ax, ay] = map(q, a), [bx, by] = map(q, b), L = Math.hypot(bx - ax, by - ay);
      const deg = ((Math.atan2(by - ay, bx - ax) * 180) / Math.PI % 90 + 90) % 90, d = Math.min(deg, 90 - deg);
      t += L * Math.min(d, cap) ** 2;
    }
    return t + reg * total * ((q.shear / 0.01) ** 2 + (q.p1 / 0.02) ** 2 + (q.p2 / 0.02) ** 2);
  };
  // the turn first, over every angle (a quarter degree apart): the length-weighted direction can follow a tray's sloped
  // walls instead of its square edges (a test tray turned 3° came out turned -7°)
  let q = { angle: angle0, shear: 0, p1: 0, p2: 0 }, v = cost(q);
  for (let a = -45; a < 45; a += 0.25) { const n = { ...q, angle: a }, c = cost(n); if (c < v - 1e-9) { q = n; v = c; } }
  const steps = { angle: [1, 0.5, 0.2, 0.1, 0.05], shear: [0.02, 0.01, 0.005, 0.002], p1: [0.04, 0.02, 0.01, 0.005, 0.002], p2: [0.04, 0.02, 0.01, 0.005, 0.002] };
  const bound = { angle: 45, shear: 0.1, p1: 0.2, p2: 0.2 };
  for (let round = 0; round < 5; round++) {
    for (const key of Object.keys(steps)) {
      const st = steps[key][Math.min(round, steps[key].length - 1)];
      for (let guard = 0, go = true; go && guard < 40; guard++) {
        go = false;
        for (const d of [st, -st]) {
          const n = { ...q, [key]: q[key] + d };
          if (Math.abs(n[key]) > bound[key]) continue;
          const c = cost(n);
          if (c < v - 1e-9) { q = n; v = c; go = true; }
        }
      }
    }
  }
  const r4 = (x) => Math.round(x * 10000) / 10000;
  // back: undoes it (the shear, the turn, then the perspective: X = u / (1 - p1 u - p2 v))
  const back = ([x, y]) => {
    const b = (y - cy) / S, a = (x - cx) / S - q.shear * b;
    const th = (-q.angle * Math.PI) / 180, c = Math.cos(th), sn = Math.sin(th);
    const u = a * c + b * sn, v = -a * sn + b * c, d = 1 - q.p1 * u - q.p2 * v;
    return [cx + (u / d) * S, cy + (v / d) * S];
  };
  return { angle: r4(q.angle), shear: r4(q.shear), p: [r4(q.p1), r4(q.p2)], cx, cy, S, at: ([x, y]) => { const [a, b] = map(q, [(x - cx) / S, (y - cy) / S]); return [cx + a * S, cy + b * S]; }, back };
}

// one feature of the pixels (brightness, darkness, warmth) split into the blank and its background; the mask of the
// blank, its contrast with the background around it, and how cleanly the feature parts the photo in two (eta: Otsu's
// between-class share of the variance)
function blankMask(img, val) {
  const { w: W, h: H } = img, N = W * H;
  const T1 = otsu(val);
  let sum = 0, sq = 0, n0 = 0, s0 = 0;
  for (let k = 0; k < N; k++) { const v = val[k]; sum += v; sq += v * v; if (v <= T1) { n0++; s0 += v; } }
  const mean = sum / N, varT = sq / N - mean * mean, w0 = n0 / N, lo = n0 ? s0 / n0 : 0, hi = n0 < N ? (sum - s0) / (N - n0) : 0;
  const eta = varT > 1e-9 ? (w0 * (1 - w0) * (hi - lo) ** 2) / varT : 0;
  const m1 = new Uint8Array(N); for (let k = 0; k < N; k++) m1[k] = val[k] > T1 ? 1 : 0;
  const c1 = label(m1, W, H);
  if (!c1.comps.length) return null;
  const big1 = c1.comps.reduce((a, b) => (b.n > a.n ? b : a));
  // the second split: between the blank's own brightness and the background just around it
  const inB = new Uint8Array(N); for (let k = 0; k < N; k++) inB[k] = c1.lab[k] === big1.id ? 1 : 0;
  const band = morph(inB, W, H, Math.max(4, Math.round(Math.min(W, H) / 40)), true);
  const vb = [], vg = [];
  for (let k = 0; k < N; k++) { if (inB[k]) vb.push(val[k]); else if (band[k]) vg.push(val[k]); }
  const Vb = quantile(vb, 0.5), Vg = quantile(vg, 0.9);
  const T = Math.max(T1, Math.min(Vb - 12, (Vb + Vg) / 2));
  let m = new Uint8Array(N); for (let k = 0; k < N; k++) m[k] = val[k] > T ? 1 : 0;
  m = morph(morph(m, W, H, MORPH.close, true), W, H, MORPH.close, false); // close: pen lines on the board
  m = morph(morph(m, W, H, MORPH.open, false), W, H, MORPH.open, true); // open: specks and threads stuck to its edge
  return { m, contrast: Vb - Vg, eta };
}

/**
 * The blank in a photo: { ok, why, w, h (pixels), outline: [[x, y]] (a closed ring, pixel corners), holes: [{ ring, cx,
 * cy, area }], angle (its main direction, degrees), box: { x0, y0, x1, y1 }, contrast, straight, area (its share of the
 * photo) }. ok false: why says what kept it from use (in Hebrew); the rest may still be there, for a look.
 */
export function silhouette(img) {
  if (!img) return { ok: false, why: 'התמונה לא נקראה (JPEG או PNG)' };
  const { w: W, h: H, rgb } = img, N = W * H;
  // three ways a blank stands out: lighter than its table (white board on dark glass), darker (on a light one), or
  // warmer (kraft: red over blue, where glass, grey tiles and white paper are neutral - a sheet of paper beside a kraft
  // blank is then no part of it, and a shadow across it changes its brightness, not its colour: W8133, METUKA)
  const V = new Uint8Array(N), D = new Uint8Array(N), K = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    const r = rgb[k * 3], g = rgb[k * 3 + 1], b = rgb[k * 3 + 2];
    V[k] = Math.max(r, g, b); D[k] = 255 - V[k]; K[k] = Math.max(0, Math.min(255, 128 + 2 * (r - b)));
  }
  const tries = [];
  for (const [name, val] of [['light', V], ['dark', D], ['warm', K]]) {
    const bm = blankMask(img, val);
    if (!bm) continue;
    const { lab, comps } = label(bm.m, W, H);
    if (!comps.length) continue;
    const blank = comps.reduce((a, b) => (b.n > a.n ? b : a));
    const touches = blank.x0 < SIL.margin || blank.y0 < SIL.margin || blank.x1 > W - 1 - SIL.margin || blank.y1 > H - 1 - SIL.margin;
    tries.push({ name, bm, lab, blank, touches, usable: !touches && blank.n >= SIL.area * N && bm.contrast >= SIL.contrast });
  }
  // the feature that parts the photo most cleanly, of those that give a blank clear of the frame
  const t = tries.filter((x) => x.usable).sort((a, b) => b.bm.eta - a.bm.eta)[0] || tries.find((x) => !x.touches) || tries[0];
  if (!t) return { ok: false, why: 'לא נמצאה קופסה בתמונה' };
  const { lab, blank, bm } = t;
  // a second piece of board, as big as a part of the blank: something lies across it
  const pieces = label(bm.m, W, H).comps.map((c) => c.n).sort((a, b) => b - a);
  const split = pieces.length > 1 && pieces[1] >= SIL.split * pieces[0];
  // the holes: background regions inside the blank (clear of the frame), at least 6 pixels
  const bg = new Uint8Array(N); for (let k = 0; k < N; k++) bg[k] = lab[k] === blank.id ? 0 : 1;
  const B = label(bg, W, H);
  const holeComps = B.comps.filter((c) => c.n >= 6 && c.x0 > 0 && c.y0 > 0 && c.x1 < W - 1 && c.y1 < H - 1);
  const isHole = new Set(holeComps.map((c) => c.id));
  // the outline: the blank with its holes filled
  const filled = new Int32Array(N);
  for (let k = 0; k < N; k++) filled[k] = lab[k] === blank.id || isHole.has(B.lab[k]) ? 1 : 0;
  const ring = traceBoundary(filled, W, H, { id: 1, x0: blank.x0, y0: blank.y0, x1: blank.x1, y1: blank.y1 });
  const outline = ring ? simplifyRing(ring, 0.8) : [];
  const holes = holeComps.map((c) => {
    const r = traceBoundary(B.lab, W, H, c);
    const pts = r ? simplifyRing(r, 0.6) : [];
    let sx = 0, sy = 0, n = 0;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (B.lab[y * W + x] === c.id) { sx += x + 0.5; sy += y + 0.5; n++; }
    return { ring: pts, cx: sx / n, cy: sy / n, area: n };
  }).filter((h) => h.ring.length >= 3);
  // the direction on a coarser outline: a turned edge in pixels is a staircase of short level and upright steps, which the
  // fine outline keeps (a blank turned 4° read as 1°)
  const coarse = ring ? simplifyRing(ring, 2) : [];
  const sq = coarse.length >= 4 ? squareness(coarse) : { angle: 0, straight: 0 };
  const perim = (P) => P.reduce((t, p, i) => t + Math.hypot(P[(i + 1) % P.length][0] - p[0], P[(i + 1) % P.length][1] - p[1]), 0);
  const ragged = coarse.length >= 4 ? perim(outline) / perim(coarse) : 9;
  const square = coarse.length >= 4 ? squareUp(coarse, sq.angle) : null;
  const out = {
    ok: true, why: '', w: W, h: H, outline, holes, angle: Math.round(sq.angle * 100) / 100, square,
    box: { x0: blank.x0, y0: blank.y0, x1: blank.x1 + 1, y1: blank.y1 + 1 },
    contrast: Math.round(bm.contrast), straight: Math.round(sq.straight * 1000) / 1000, ragged: Math.round(ragged * 1000) / 1000, area: Math.round((Math.abs(polygonArea(outline)) / N) * 1000) / 1000,
    polarity: t.name,
  };
  // on kraft: a light, neutral thing within the blank's hull (paper, a steel ruler) lies on it
  let covered = false;
  if (t.name === 'warm' && outline.length >= 3) {
    const hull = convexHull(outline);
    const vb = [], kw = [];
    for (let k = 0; k < N; k += 7) if (lab[k] === blank.id) { vb.push(Math.max(rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2])); kw.push(rgb[k * 3] - rgb[k * 3 + 2]); }
    const boardV = quantile(vb, 0.5), boardWarm = quantile(kw, 0.5);
    let n = 0;
    for (let y = blank.y0; y <= blank.y1; y++) for (let x = blank.x0; x <= blank.x1; x++) {
      const k = y * W + x;
      if (lab[k] === blank.id) continue;
      const r = rgb[k * 3], g = rgb[k * 3 + 1], b = rgb[k * 3 + 2];
      if (Math.max(r, g, b) >= boardV - 25 && r - b < boardWarm / 2 && insideConvex(hull, x + 0.5, y + 0.5)) n++;
    }
    covered = n >= SIL.cover * blank.n;
  }
  const why = t.touches ? 'הקופסה נוגעת בשולי התמונה, או שסרגל או סרט חוצים אותה עד השוליים'
    : split ? 'סרגל, סרט או נייר חוצים את הקופסה: היא נראית בתמונה כמה חלקים'
      : covered ? 'נייר או סרגל מונחים על הקופסה ומסתירים חלק מקו המתאר'
    : out.area < SIL.area ? 'הקופסה קטנה מדי בתמונה'
      : out.contrast < SIL.contrast ? 'אין מספיק ניגוד בין הקופסה לרקע (רקע כהה עדיף)'
        : out.ragged > SIL.ragged ? 'קו המתאר משונן: הקופסה לא הופרדה מהרקע'
          : holes.length > 120 ? 'יותר מדי כתמים בתוך הקופסה: הקופסה לא הופרדה מהרקע' : '';
  if (why) { out.ok = false; out.why = why; }
  // the photo and the board's own pixels (the blank without its holes), for looking at its creases (outline-match.mjs
  // creaseSupport); not part of the answer's JSON
  const board = new Uint8Array(N); for (let k = 0; k < N; k++) board[k] = lab[k] === blank.id ? 1 : 0;
  Object.defineProperty(out, 'img', { value: img, enumerable: false });
  Object.defineProperty(out, 'board', { value: board, enumerable: false });
  return out;
}

/** the photo's bytes -> its blank (silhouette); never throws */
export async function photoSilhouette(bytes, mediaType) {
  try { return silhouette(await readImage(bytes, mediaType)); } catch (e) { return { ok: false, why: `התמונה לא נקראה: ${String(e.message || e)}` }; }
}

// ---- the folds seen on the board (owner, 26.10.2026: "אני מצפה מהמערכת שלא מזהה, לבצע המרה מהתמונה לקו סכין, זה לצורך
// תמחור"): a box that is none of the styles gets its die traced from the photo, and its folds with it ----

/** a fold is a groove this many grey levels deep (across it, against both sides 2 px out); a line of them at least
 *  `len` mm long and `fill` of it seen; gaps up to `gap` mm (a dashed line, a fold under a pen mark) do not end it; a line
 *  of regular dashes (`dash` mm or shorter, alike) is a perforation, any other a crease; and seen that much more (`apart`)
 *  than the same line moved 5 px either way - a peeled or stained board is grooved all over, a fold only along itself;
 *  and a fold of a die starts at an edge: the stretches of one line, together `fold` mm or more and `span` of their own
 *  reach, touch the blank's edge (within `touch` mm: the board is looked at `edge` px in from it) at one end at least, and
 *  run on to it where it is within `reach` mm
 *  (the cone blank's peeled lid panel gave dozens of short lines floating in its middle; its inner folds end at a corner) */
export const FOLDS = { dip: 3, len: 15, fill: 0.35, gap: 6, edge: 4, apart: 0.3, span: 0.5, dash: 4, fold: 25, touch: 6, reach: 12 };

/**
 * The straight folds the photo shows on the blank: creases and perforations, [{ a: [x, y], b: [x, y], kind: 'crease' |
 * 'perf', fill }] in the photo's pixels. A groove (a narrow dip across) is looked for on the board, clear of its edge
 * (FOLDS.edge px) and of pen ink; the grooves vote for straight lines (a Hough transform, each groove for the lines across
 * its own direction); each line found is followed along the board, and its stretches of grooves, joined over short
 * gaps, are the folds. mmPx: the photo's pixel in mm (the overall size the model read).
 */
export function foldLines(sil, mmPx) {
  const img = sil?.img, board = sil?.board;
  if (!img || !board || !(mmPx > 0)) return [];
  const { w: W, h: H, rgb } = img, N = W * H;
  const V = new Float32Array(N), ok = new Uint8Array(N), ink = new Uint8Array(N);
  const inner = morph(board, W, H, FOLDS.edge, false);
  // pen ink (the handwritten sizes and their arrows): blue over red - at 800 pixels a thin line is half board, so its
  // saturation is low (140 / 139 / 161) - and a pixel round it
  for (let k = 0; k < N; k++) {
    const r = rgb[k * 3], g = rgb[k * 3 + 1], b = rgb[k * 3 + 2], mx = Math.max(r, g, b);
    V[k] = (r + g + b) / 3;
    ink[k] = (b - r >= 12 && b >= g) || (mx && (mx - Math.min(r, g, b)) / mx > 0.25) ? 1 : 0;
  }
  const inked = morph(ink, W, H, 1, true);
  for (let k = 0; k < N; k++) ok[k] = inner[k] && !inked[k] ? 1 : 0;
  // the groove at each pixel: the deepest of four directions across, and that direction (0°, 45°, 90°, 135°)
  const DIRS = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071]];
  const resp = new Float32Array(N), dir = new Uint8Array(N);
  const at = (x, y) => { const i = Math.round(x), j = Math.round(y); if (i < 0 || j < 0 || i >= W || j >= H) return null; const k = j * W + i; return ok[k] ? V[k] : null; };
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    const k = y * W + x;
    if (!ok[k]) continue;
    let best = 0, bd = 0;
    DIRS.forEach(([dx, dy], i) => { const a = at(x + 2 * dx, y + 2 * dy), b = at(x - 2 * dx, y - 2 * dy); if (a == null || b == null) return; const d = (a + b) / 2 - V[k]; if (d > best) { best = d; bd = i; } });
    resp[k] = best; dir[k] = bd;
  }
  // the lines: rho = x cos(t) + y sin(t), t the line's normal (the groove's direction across), 1° and 1 px apart
  const R = Math.ceil(Math.hypot(W, H)), acc = new Float32Array(180 * (2 * R + 1));
  for (let k = 0; k < N; k++) {
    if (resp[k] < FOLDS.dip) continue;
    const x = k % W, y = (k / W) | 0, t0 = dir[k] * 45;
    for (let dt = -22; dt <= 22; dt++) {
      const t = (t0 + dt + 180) % 180, th = (t * Math.PI) / 180;
      acc[t * (2 * R + 1) + Math.round(x * Math.cos(th) + y * Math.sin(th)) + R] += resp[k];
    }
  }
  // the strongest lines first, each one's neighbourhood (3°, 4 px) then left out
  const minVotes = (FOLDS.len / mmPx) * FOLDS.dip * FOLDS.fill * 2;
  const peaks = [];
  for (let t = 0; t < 180; t++) for (let r = 0; r <= 2 * R; r++) { const v = acc[t * (2 * R + 1) + r]; if (v >= minVotes) peaks.push([v, t, r - R]); }
  peaks.sort((a, b) => b[0] - a[0]);
  const lines = [], taken = [];
  const same = (l) => lines.some((m) => {
    const dt = Math.min(Math.abs(m.t - l.t), 180 - Math.abs(m.t - l.t)), mid = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
    const vx = m.b[0] - m.a[0], vy = m.b[1] - m.a[1], L2 = vx * vx + vy * vy, u = L2 ? Math.max(0, Math.min(1, ((mid[0] - m.a[0]) * vx + (mid[1] - m.a[1]) * vy) / L2)) : 0;
    return dt <= 4 && Math.hypot(m.a[0] + vx * u - mid[0], m.a[1] + vy * u - mid[1]) <= 3 / mmPx;
  });
  for (const [, t, rho] of peaks) {
    if (lines.length >= 80) break;
    if (taken.some(([tt, rr]) => Math.min(Math.abs(tt - t), 180 - Math.abs(tt - t)) <= 3 && Math.abs(rr - rho) <= 4)) continue;
    taken.push([t, rho]);
    // the Hough line is good to a degree and a pixel or two: first moved onto its grooves - at each point along it the
    // deepest groove within 4 px across, of the line's own direction - and fitted straight through them
    let th = (t * Math.PI) / 180, nx = Math.cos(th), ny = Math.sin(th), ux = -ny, uy = nx, x0 = nx * rho, y0 = ny * rho, tt = t;
    // (any of the groove's directions: a pixel-wide groove reads deepest across a diagonal as often as straight across -
    // the cone blank's folds: 86% seen so, 52% held to their own direction)
    const deepest = (x, y, reach) => {
      let best = null;
      for (let o = -reach; o <= reach; o += 0.5) {
        const k = Math.round(y + ny * o) * W + Math.round(x + nx * o);
        if (k < 0 || k >= N || !ok[k] || resp[k] < FOLDS.dip) continue;
        if (!best || resp[k] > best.r) best = { r: resp[k], o };
      }
      return best;
    };
    {
      const pts = [];
      for (let s = -R; s <= R; s += 2) {
        const x = x0 + ux * s, y = y0 + uy * s;
        if (x < 5 || y < 5 || x >= W - 5 || y >= H - 5) continue;
        const d = deepest(x, y, 4);
        if (d) pts.push([x + nx * d.o, y + ny * d.o]);
      }
      if (pts.length >= 12) {
        let P = pts, fit = null;
        for (let round = 0; round < 3; round++) {
          const n = P.length, mx = P.reduce((q, p) => q + p[0], 0) / n, my = P.reduce((q, p) => q + p[1], 0) / n;
          let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of P) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
          const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), vx = Math.cos(ang), vy = Math.sin(ang);
          fit = { mx, my, vx, vy };
          const keep = P.filter(([x, y]) => Math.abs((x - mx) * -vy + (y - my) * vx) <= 1.5);
          if (keep.length < 12 || keep.length === P.length) break;
          P = keep;
        }
        // the refined line, its normal as the Hough angle (0..180)
        ux = fit.vx; uy = fit.vy; nx = -uy; ny = ux;
        if (ny < 0 || (ny === 0 && nx < 0)) { nx = -nx; ny = -ny; }
        tt = ((Math.atan2(ny, nx) * 180) / Math.PI + 180) % 180;
        const r2 = fit.mx * nx + fit.my * ny;
        x0 = nx * r2; y0 = ny * r2; ux = -ny; uy = nx;
      }
    }
    // along the line: at each pixel, the groove within 1.5 px across, its own direction near the line's normal
    const hits = [];
    for (let s = -R; s <= R; s++) {
      const x = x0 + ux * s, y = y0 + uy * s;
      if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) continue;
      const best = deepest(x, y, 1.5);
      hits.push({ s, on: !!best, o: best ? best.o : 0, inner: !!ok[Math.round(y) * W + Math.round(x)] });
    }
    // the share of a stretch of the line (or of the line moved across by off px) with a groove along it
    const fillAt = (s0, s1, off) => {
      let n = 0, on = 0;
      for (let s = s0; s <= s1; s++) {
        const x = x0 + ux * s + nx * off, y = y0 + uy * s + ny * off;
        if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) continue;
        n++;
        if (deepest(x, y, 1.5)) on++;
      }
      return n ? on / n : 0;
    };
    // stretches of grooves joined over short gaps; a stretch ends where the line leaves the board
    const gap = FOLDS.gap / mmPx;
    let run = null;
    const close = () => {
      if (!run) return;
      const L = (run.s1 - run.s0) * mmPx, fill = run.n / (run.s1 - run.s0 + 1);
      if (L >= FOLDS.len && fill >= FOLDS.fill && fill - Math.max(fillAt(run.s0, run.s1, 5), fillAt(run.s0, run.s1, -5)) >= FOLDS.apart) {
        const o = run.o / run.n;
        // a perforation: six dashes or more, their period short and alike
        const per = run.starts.slice(1).map((v, i) => v - run.starts[i]), mean = per.length ? per.reduce((q, v) => q + v, 0) / per.length : 0;
        const cv = per.length ? Math.sqrt(per.reduce((q, v) => q + (v - mean) ** 2, 0) / per.length) / mean : 9;
        const dashed = per.length >= 6 && mean * mmPx <= FOLDS.dash && cv <= 0.5;
        const l = { a: [x0 + ux * run.s0 + nx * o, y0 + uy * run.s0 + ny * o], b: [x0 + ux * run.s1 + nx * o, y0 + uy * run.s1 + ny * o], kind: dashed ? 'perf' : 'crease', fill: Math.round(fill * 100) / 100, t: tt };
        if (!same(l)) lines.push(l);
      }
      run = null;
    };
    for (const h of hits) {
      if (!h.inner) { close(); continue; }
      if (h.on) {
        if (run && h.s - run.last > gap) close();
        if (!run) run = { s0: h.s, s1: h.s, last: h.s, n: 0, o: 0, starts: [h.s] };
        else if (h.s - run.last > 1) run.starts.push(h.s);
        run.s1 = h.s; run.last = h.s; run.n++; run.o += h.o;
      }
    }
    close();
  }
  // the stretches of one line (the same direction within 3°, 2 px apart at most) joined; a fold touches the edge
  const len = (l) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
  const groups = [];
  for (const l of lines.sort((p, q) => len(q) - len(p))) {
    const g = groups.find((m) => {
      if (Math.min(Math.abs(m.t - l.t), 180 - Math.abs(m.t - l.t)) > 3) return false;
      const ux = (m.b[0] - m.a[0]) / len(m), uy = (m.b[1] - m.a[1]) / len(m), off = (p) => Math.abs((p[0] - m.a[0]) * -uy + (p[1] - m.a[1]) * ux);
      return off(l.a) <= 2 && off(l.b) <= 2;
    });
    if (g) g.parts.push(l); else groups.push({ ...l, parts: [l] });
  }
  const O = sil.outline, out = [];
  for (const g of groups) {
    const ux = (g.b[0] - g.a[0]) / len(g), uy = (g.b[1] - g.a[1]) / len(g), [ax, ay] = g.a;
    const along = (p) => (p[0] - ax) * ux + (p[1] - ay) * uy;
    const iv = g.parts.map((p) => [Math.min(along(p.a), along(p.b)), Math.max(along(p.a), along(p.b))]).sort((p, q) => p[0] - q[0]);
    const lo = iv[0][0], hi = Math.max(...iv.map((v) => v[1]));
    let covered = 0, end = -Infinity;
    for (const [p, q] of iv) { if (q > end) { covered += q - Math.max(p, end); end = q; } }
    if (covered * mmPx < FOLDS.fold || covered / (hi - lo) < FOLDS.span) continue;
    // the outline's crossings next to its ends
    const ts = [];
    for (let i = 0; i < O.length; i++) {
      const [px, py] = O[i], [qx, qy] = O[(i + 1) % O.length], ex = qx - px, ey = qy - py, den = ux * ey - uy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const tt = ((px - ax) * ey - (py - ay) * ex) / den, s2 = ((px - ax) * uy - (py - ay) * ux) / den;
      if (s2 >= 0 && s2 <= 1) ts.push(tt);
    }
    const t0 = Math.max(...ts.filter((x) => x <= lo + 1), -Infinity), t1 = Math.min(...ts.filter((x) => x >= hi - 1), Infinity);
    const gap0 = (lo - t0) * mmPx, gap1 = (t1 - hi) * mmPx;
    if (!(gap0 <= FOLDS.touch || gap1 <= FOLDS.touch)) continue; // floating in a panel: no fold
    const from = gap0 <= FOLDS.reach ? t0 : lo, to = gap1 <= FOLDS.reach ? t1 : hi;
    const fill = g.parts.reduce((t, p) => t + p.fill * len(p), 0) / g.parts.reduce((t, p) => t + len(p), 0);
    const perf = g.parts.filter((p) => p.kind === 'perf').reduce((t, p) => t + len(p), 0) > 0.5 * g.parts.reduce((t, p) => t + len(p), 0);
    out.push({ a: [ax + ux * from, ay + uy * from], b: [ax + ux * to, ay + uy * to], kind: perf ? 'perf' : 'crease', fill: Math.round(fill * 100) / 100, span: Math.round((covered / (hi - lo)) * 100) / 100 });
  }
  return out;
}
