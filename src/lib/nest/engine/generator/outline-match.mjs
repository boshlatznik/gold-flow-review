// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// The styles fitted to the blank's own outline in the photo (silhouette.mjs): the box recognised by what the photo
// shows, not by what a model wrote about it (owner, 26.10.2026: a crash-lock blank, its sizes handwritten on it - 293,
// 235 and 89 - came back as "a box from the photo" drawn as a 6 x 5 grid; "המארז הוא תחתית אוטומטית עם מנעול. אין
// סיבה שלא תזהה").
//
// The outline in pixels is laid on the blank's overall size as the model read it (the handwritten size that spans the
// blank, or the ruler: what models read best, the backup model too), each way on its own - a photo taken at a slight
// slant is shorter one way. Every style the model may name is then fitted to it like a die maker's die (truth.mjs), by
// its main sizes and on the outline alone (a photo shows no creases): first brought to the blank's size from a few
// starting proportions, the nearest at a coarse look fitted in full. The measure, both ways: the share of each outline
// within OUTLINE.tol mm of the other's, and the mean distance.
//
// A style is the box when its outline covers the photo's and the photo's covers it (OUTLINE.cover both ways), within
// OUTLINE.mean on the mean, and clearly ahead of every other style (OUTLINE.margin): the crash-lock blank 0.83 / 0.78
// at 2.4 mm, its L 88.8 against the handwritten 89; the 1-2-3 bottom next at 0.61. Holes, slots and windows are not in
// the outline (they are the photo's own cut details, silhouette.mjs keeps them apart), so they never stop a match.
import ClipperPkg from 'clipper-lib';
import { STYLES, generateUnit } from './index.mjs';
import { flatten } from '../geom.mjs';
import { MORPH, foldLines } from './silhouette.mjs';
import { simplifyRing } from '../geom.mjs';
import { fitHole, photoHolesOn, ownCuts } from './holes.mjs';

/** tol: mm for a point to lie on the other outline; cover: that share of each outline, both ways; mean: mm on the mean
 *  (a sample farther than cap counts as cap); margin: ahead of the next style by this much cover; aspect: the photo's
 *  proportions and the overall size the model read may differ by this much (a slant, a size read a little off) */
export const OUTLINE = { tol: 4, cover: 0.75, mean: 3.2, margin: 0.1, aspect: 0.08, stretch: 0.05, cap: 8 };
const STEP = 1.5;

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const photoStyles = () => Object.entries(STYLES).filter(([, s]) => !s.hidden || s.photo).map(([id]) => id);

function sample(segs, step = STEP) {
  const out = [];
  for (const [a, b, c, d] of segs) {
    const n = Math.max(1, Math.ceil(Math.hypot(c - a, d - b) / step));
    for (let k = 0; k < n; k++) out.push([a + ((c - a) * k) / n, b + ((d - b) * k) / n]);
  }
  return out;
}
// the distance from a point to the nearest of a set of segments, up to OUTLINE.cap: a grid of cap-sized cells, numbered,
// each segment in every cell its box touches (raster.mjs SegIndex does the same with string keys and a Set per query;
// the fit asks some hundred thousand times)
class Near {
  constructor(segs) {
    const c = OUTLINE.cap;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [a, b, cc, d] of segs) { x0 = Math.min(x0, a, cc); x1 = Math.max(x1, a, cc); y0 = Math.min(y0, b, d); y1 = Math.max(y1, b, d); }
    this.x0 = x0 - c; this.y0 = y0 - c;
    this.nx = Math.max(1, Math.ceil((x1 - x0) / c) + 3); this.ny = Math.max(1, Math.ceil((y1 - y0) / c) + 3);
    this.s = new Float64Array(segs.length * 4); this.stamp = new Uint32Array(segs.length); this.gen = 0;
    this.cells = new Array(this.nx * this.ny);
    segs.forEach((q, i) => {
      this.s.set(q, i * 4);
      const i0 = Math.floor((Math.min(q[0], q[2]) - this.x0) / c), i1 = Math.floor((Math.max(q[0], q[2]) - this.x0) / c);
      const j0 = Math.floor((Math.min(q[1], q[3]) - this.y0) / c), j1 = Math.floor((Math.max(q[1], q[3]) - this.y0) / c);
      for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) (this.cells[j * this.nx + ii] ||= []).push(i);
    });
  }
  dist(x, y) {
    const c = OUTLINE.cap, ci = Math.floor((x - this.x0) / c), cj = Math.floor((y - this.y0) / c), S = this.s;
    let best = c * c;
    const g = ++this.gen;
    for (let j = cj - 1; j <= cj + 1; j++) {
      if (j < 0 || j >= this.ny) continue;
      for (let i = ci - 1; i <= ci + 1; i++) {
        if (i < 0 || i >= this.nx) continue;
        const cell = this.cells[j * this.nx + i];
        if (!cell) continue;
        for (const q of cell) {
          if (this.stamp[q] === g) continue;
          this.stamp[q] = g;
          const a = S[q * 4], b = S[q * 4 + 1], vx = S[q * 4 + 2] - a, vy = S[q * 4 + 3] - b, L2 = vx * vx + vy * vy;
          let t = L2 ? ((x - a) * vx + (y - b) * vy) / L2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = a + vx * t - x, dy = b + vy * t - y, d2 = dx * dx + dy * dy;
          if (d2 < best) best = d2;
        }
      }
    }
    return Math.sqrt(best);
  }
}
const ringSegs = (P) => P.map((p, i) => [p[0], p[1], P[(i + 1) % P.length][0], P[(i + 1) % P.length][1]]);

/**
 * The silhouette (pixels) in mm: turned square (its main angle), its box laid on the overall size [w, h] the way round
 * that fits its proportions. Returns { outline, holes: [{ ring, cx, cy, area }], w, h, scale: [sx, sy] (mm per pixel),
 * turn: { angle, cx, cy, swap } } with the outline's box at (0, 0) - (w, h); or { error } when the proportions are not
 * the overall size's.
 */
export function shapeMm(sil, overall) {
  // squared up (silhouette.mjs squareUp: turn, shear, perspective); an older silhouette without it: turned only
  const th = (-sil.angle * Math.PI) / 180, cs = Math.cos(th), sn = Math.sin(th), cx0 = sil.w / 2, cy0 = sil.h / 2;
  const rot = sil.square?.at || (([x, y]) => [cx0 + (x - cx0) * cs - (y - cy0) * sn, cy0 + (x - cx0) * sn + (y - cy0) * cs]);
  const O = sil.outline.map(rot);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of O) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const bw = x1 - x0, bh = y1 - y0;
  let [ow, oh] = overall;
  if ((bw >= bh) !== (ow >= oh)) [ow, oh] = [oh, ow];
  const off = (bw / bh) / (ow / oh) - 1;
  let sx = ow / bw, sy = oh / bh, from = '';
  // each way on its own (a photo taken at a slant is shorter one way: the crash-lock blank 2.5%, a test photo up to 6%).
  // But a handwritten size may run down the middle of the blank rather than across its box (the cone blank: 232 from its
  // arched top to its hollow bottom, its corners hanging lower): where the outline's own reach along the middle line is
  // short of its box, and laying the size on the box would stretch the photo more than a slant does (OUTLINE.stretch),
  // the size is laid on the middle line when that stretches it less
  const through = (vertical, at) => {
    const hits = [];
    for (let i = 0; i < O.length; i++) {
      const [px, py] = O[i], [qx, qy] = O[(i + 1) % O.length], [p, q, c, d] = vertical ? [px, py, qx, qy] : [py, px, qy, qx];
      if ((p <= at) !== (c <= at) && c !== p) hits.push(q + ((at - p) * (d - q)) / (c - p));
    }
    return hits.length >= 2 ? Math.max(...hits) - Math.min(...hits) : 0;
  };
  const stretch = (u, v) => Math.abs(u / v - 1);
  if (stretch(sx, sy) > OUTLINE.stretch) {
    const down = through(true, (x0 + x1) / 2), across = through(false, (y0 + y1) / 2);
    const ways = [];
    if (down > 0 && down < 0.95 * bh) ways.push(['height', ow / bw, oh / down]);
    if (across > 0 && across < 0.95 * bw) ways.push(['width', ow / across, oh / bh]);
    const best = ways.sort((p, q) => stretch(p[1], p[2]) - stretch(q[1], q[2]))[0];
    if (best && stretch(best[1], best[2]) < stretch(sx, sy)) { [from, sx, sy] = best; }
  }
  if (stretch(sx, sy) > OUTLINE.aspect) return { error: `צורת הקופסה בתמונה (${Math.round(bw)}×${Math.round(bh)} פיקסלים) לא בפרופורציה של מידת הפריסה ${Math.round(ow)}×${Math.round(oh)}`, off: r3(off) };
  const mm = ([x, y]) => [r3((x - x0) * sx), r3((y - y0) * sy)];
  return {
    outline: O.map(mm), w: r3(bw * sx), h: r3(bh * sy), scale: [r3(sx), r3(sy)], off: r3(off), ...(from ? { scaleFrom: from } : {}),
    holes: (sil.holes || []).map((hl) => { const ring = hl.ring.map(rot).map(mm); const [cx, cy] = mm(rot([hl.cx, hl.cy])); return { ring, cx, cy, area: r2(hl.area * sx * sy) }; }),
    turn: { angle: sil.angle, x0, y0 },
  };
}

/** the photo's outline (mm) prepared once: its segments centred on its box, samples and index; mmPx: its pixel in mm */
export function prepareShape(shape) {
  const cx = shape.w / 2, cy = shape.h / 2;
  const cut = ringSegs(shape.outline).map(([a, b, c, d]) => [a - cx, b - cy, c - cx, d - cy]);
  return { cut, s: sample(cut), idx: new Near(cut), w: shape.w, h: shape.h, mmPx: shape.scale ? (shape.scale[0] + shape.scale[1]) / 2 : 0 };
}

// A unit's outline as the photo shows it: the photo's outline was closed over (pen lines) and opened (specks) by a few
// pixels (silhouette.mjs MORPH), which also closes a narrow gap between two flaps and drops a thin strip; the unit gets
// the same, in mm, before its cover is measured (the mailer's 2 mm reliefs left its own die on its photo at 75%).
const C = ClipperPkg, CS = 1000;
function offsetRing(P, r) {
  const co = new C.ClipperOffset(2, 0.25 * CS);
  co.AddPath(P.map(([x, y]) => ({ X: Math.round(x * CS), Y: Math.round(y * CS) })), C.JoinType.jtMiter, C.EndType.etClosedPolygon);
  const out = new C.Paths();
  co.Execute(out, r * CS);
  if (!out.length) return null;
  return out.reduce((a, b) => (Math.abs(C.Clipper.Area(b)) > Math.abs(C.Clipper.Area(a)) ? b : a)).map((p) => [p.X / CS, p.Y / CS]);
}
const photographed = new WeakMap();
function asPhotographed(unit, mmPx) {
  let m = photographed.get(unit);
  if (!m) photographed.set(unit, (m = new Map()));
  if (!m.has(mmPx)) {
    let P = unit.outline;
    for (const r of [MORPH.close, -MORPH.close, -MORPH.open, MORPH.open]) P = offsetRing(P, r * mmPx) || P;
    m.set(mmPx, P);
  }
  return m.get(mmPx);
}

// 8 orientations (rotations of 90° times mirror), as truth.mjs
const orient = (k) => ([x, y]) => { let p = k & 4 ? [-x, y] : [x, y]; for (let i = 0; i < (k & 3); i++) p = [-p[1], p[0]]; return p; };
/** a unit's outline (or the ring given) in orientation k, centred on its box; and the centre it was moved by */
function unitCut(u, k, ring = u.outline) {
  const pts = ring.map(orient(k));
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of pts) { a = Math.min(a, x); c = Math.max(c, x); b = Math.min(b, y); d = Math.max(d, y); }
  const mx = (a + c) / 2, my = (b + d) / 2;
  return { segs: ringSegs(pts.map(([x, y]) => [x - mx, y - my])), mx, my };
}

/** how a unit's outline lies on the photo's, in orientation k: { mean, cover: [photo's on ours, ours on the photo's] };
 *  asPhoto: the unit's outline as the photo would show it (the measure the decisions use; the descent goes without) */
export function outlineScore(ref, unit, k, coarse = false, asPhoto = false) {
  const g = unitCut(unit, k, asPhoto && ref.mmPx ? asPhotographed(unit, ref.mmPx) : unit.outline).segs, gi = new Near(g), st = coarse ? 3 : 1;
  let s1 = 0, n1 = 0, c1 = 0, s2 = 0, n2 = 0, c2 = 0;
  for (const [x, y] of sample(g, STEP * st)) { const d = ref.idx.dist(x, y); s1 += d; n1++; if (d <= OUTLINE.tol) c1++; }
  for (let i = 0; i < ref.s.length; i += st) { const d = gi.dist(ref.s[i][0], ref.s[i][1]); s2 += d; n2++; if (d <= OUTLINE.tol) c2++; }
  return { mean: r3((s1 + s2) / (n1 + n2)), cover: [r3(c2 / n2), r3(c1 / n1)] };
}
const minCover = (m) => Math.min(m.cover[0], m.cover[1]);

/** the best orientation of a unit as it is (no sizes fitted): the model's described die, a style at the model's sizes */
export function agreement(ref, unit) {
  let best = null;
  for (let k = 0; k < 8; k++) { const m = outlineScore(ref, unit, k, false, true); if (!best || m.mean < best.mean) best = { ...m, k }; }
  return best;
}

/**
 * One style fitted to the photo's outline by its main sizes. guesses: starting sizes ({ L, W, D }, the model's);
 * quick: brought to the blank's size and looked at only. Returns { style, params, all, k, mean, cover } or null.
 *
 * The blank's overall size leaves one free proportion of three sizes (two of four): the starts are a grid of proportions
 * (L to W, D to both, from the style's own) and the model's sizes, each brought to the blank's size by Newton steps, and
 * looked at in the four orientations of that size; the two nearest go down by single and paired steps (at the blank's
 * size a tube's L trades for its W: one size at a time, the descent stops where neither alone can move). Units are
 * built once per size (a template style takes a few milliseconds).
 */
export function fitOutline(ref, style, guesses = [], { quick = false } = {}) {
  const s = STYLES[style];
  const keys = s.params.filter((p) => p.main && p.key !== 'caliper' && p.type !== 'choice').map((p) => p.key);
  const base = Object.fromEntries(s.params.filter((p) => p.def != null).map((p) => [p.key, p.def]));
  const memo = new Map();
  const tryUnit = (p) => {
    const id = JSON.stringify(p);
    if (!memo.has(id)) { let u = null; try { u = generateUnit(style, p); } catch { u = null; } memo.set(id, u); }
    return memo.get(id);
  };
  const moves = (step) => {
    const out = [];
    for (const a of keys) for (const d of [step, -step]) out.push({ [a]: d });
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) for (const d of [step, -step]) for (const e of [step, -step]) out.push({ [keys[i]]: d, [keys[j]]: e });
    return out;
  };
  const moved = (p, mv) => { const q = { ...p }; for (const [key, d] of Object.entries(mv)) { q[key] = r2(p[key] + d); if (q[key] <= 1) return null; } return q; };
  // the starts: the style's proportions, L against W and D against both, stretched
  const starts = [];
  const grid = keys.includes('L') && keys.includes('W') ? [0.6, 1, 1.7] : [1];
  const deep = keys.includes('D') ? [0.3, 0.6, 1, 1.8] : [1];
  for (const v of [{}, ...(s.fitVariants || [])]) for (const a of grid) for (const d of deep) {
    const p = { ...base, ...v };
    if (a !== 1) { p.L = r2(p.L * Math.sqrt(a)); p.W = r2(p.W / Math.sqrt(a)); }
    if (d !== 1) p.D = r2(p.D * d);
    starts.push(p);
  }
  for (const g of guesses) { const p = { ...base }; for (const key of keys) if (+g?.[key] > 0) p[key] = +g[key]; if (keys.every((key) => +p[key] > 0)) starts.push(p); }
  // brought to the blank's size, either way round: Newton steps on its width and height, each size moved in proportion
  // to itself (the least change that reaches the size), at most 30% a step
  const toSize = (p0) => {
    let p = { ...p0 }, u = tryUnit(p);
    if (!u) return null;
    const turned = Math.abs(u.bbox.w - ref.h) + Math.abs(u.bbox.h - ref.w) < Math.abs(u.bbox.w - ref.w) + Math.abs(u.bbox.h - ref.h);
    const [tw, th] = turned ? [ref.h, ref.w] : [ref.w, ref.h];
    for (let it = 0; it < 8; it++) {
      const f = [u.bbox.w - tw, u.bbox.h - th];
      if (Math.abs(f[0]) + Math.abs(f[1]) < 0.5) break;
      // J (2 x n) in relative terms: the size change for a 1% change of each size
      const J = keys.map((key) => { const q = { ...p, [key]: r2(p[key] * 1.01) }; const uq = tryUnit(q); return uq ? [(uq.bbox.w - u.bbox.w) / 0.01, (uq.bbox.h - u.bbox.h) / 0.01] : [0, 0]; });
      const a = J.reduce((t, j) => t + j[0] * j[0], 0), b = J.reduce((t, j) => t + j[0] * j[1], 0), c = J.reduce((t, j) => t + j[1] * j[1], 0);
      const det = a * c - b * b;
      let y;
      if (Math.abs(det) > 1e-9) y = [(c * -f[0] - b * -f[1]) / det, (a * -f[1] - b * -f[0]) / det];
      else if (a + c > 1e-9) y = [-f[0] / (a + c), -f[1] / (a + c)];
      else break;
      let q = null, uq = null;
      for (let damp = 1; damp >= 0.12 && !uq; damp /= 2) {
        q = { ...p };
        keys.forEach((key, i) => { const rel = Math.max(-0.3, Math.min(0.3, damp * (J[i][0] * y[0] + J[i][1] * y[1]))); q[key] = r2(p[key] * (1 + rel)); });
        uq = keys.every((key) => q[key] > 1) ? tryUnit(q) : null;
      }
      if (!uq) break;
      p = q; u = uq;
    }
    return { p, u, turned };
  };
  const sized = [];
  for (const st of starts) {
    const z = toSize(st);
    if (!z || Math.abs(z.u.bbox.w - (z.turned ? ref.h : ref.w)) + Math.abs(z.u.bbox.h - (z.turned ? ref.w : ref.h)) > 0.05 * (ref.w + ref.h)) continue;
    if (!sized.some((x) => keys.every((key) => Math.abs(x.p[key] - z.p[key]) < 0.5))) sized.push(z);
  }
  if (!sized.length) return null;
  // the four orientations of the blank's size (a quarter turn swaps width and height)
  const ks = (turned) => [0, 1, 2, 3, 4, 5, 6, 7].filter((k) => (k & 1) === (turned ? 1 : 0));
  const look = sized.map(({ p, u, turned }) => { let best = null; for (const k of ks(turned)) { const m = outlineScore(ref, u, k, true); if (!best || m.mean < best.m.mean) best = { m, k }; } return { p, u, turned, ...best }; })
    .sort((a, b) => a.m.mean - b.m.mean);
  const done = (x) => ({ style, params: Object.fromEntries(keys.map((key) => [key, x.p[key]])), all: x.p, k: x.k, mean: x.m.mean, cover: x.m.cover });
  if (quick) return done(look[0]);
  let best = null;
  for (const st of look.slice(0, 2)) {
    let { p, u, k } = st, v = outlineScore(ref, u, k, true).mean;
    for (const step of [8, 4, 2, 1]) {
      const coarse = step >= 2;
      if (!coarse) v = outlineScore(ref, u, k).mean;
      for (let guard = 0, go = true; go && guard < 30; guard++) {
        go = false;
        for (const mv of moves(step)) {
          const q = moved(p, mv);
          const uq = q && tryUnit(q);
          if (!uq) continue;
          const dq = outlineScore(ref, uq, k, coarse).mean;
          if (dq < v - 1e-6) { p = q; u = uq; v = dq; go = true; }
        }
      }
      for (let kk = 0; kk < 8; kk++) { const d = outlineScore(ref, u, kk, coarse).mean; if (d < v - 1e-6) { v = d; k = kk; } }
    }
    const m = outlineScore(ref, u, k, false, true);
    if (!best || m.mean < best.mean) best = done({ p, k, m });
  }
  return best;
}

/**
 * Every style the model may name, fitted to the photo's outline: the nearest at a coarse look (refine of them in full).
 * Returns { style (the box, or null), params, mean, cover, ranked: [{ style, params, mean, cover, k }], why, ms }.
 * guess: the model's answer ({ style, L, W, D }): its sizes are a start for its own style.
 */
export function matchOutline(ref, { guess = null, styles = photoStyles(), refine = 4 } = {}) {
  const t0 = Date.now();
  const gs = (st) => (guess?.style === st ? [guess] : []);
  const quick = styles.map((st) => { try { return fitOutline(ref, st, gs(st), { quick: true }); } catch { return null; } }).filter(Boolean)
    .sort((a, b) => a.mean - b.mean);
  const full = quick.slice(0, refine).map((q) => { try { return fitOutline(ref, q.style, [...gs(q.style), q.all]); } catch { return null; } }).filter(Boolean);
  const ranked = [...full.sort((a, b) => minCover(b) - minCover(a) || a.mean - b.mean), ...quick.slice(refine)];
  const [best, next] = ranked;
  const ok = !!best && minCover(best) >= OUTLINE.cover && best.mean <= OUTLINE.mean && (!next || minCover(best) - minCover(next) >= OUTLINE.margin);
  const why = ok ? '' : !best ? 'אף סגנון לא נבנה במידת הפריסה'
    : minCover(best) < OUTLINE.cover || best.mean > OUTLINE.mean ? `הקרוב ביותר, ${STYLES[best.style].name}, מכסה ${Math.round(minCover(best) * 100)}% מקו המתאר (צריך ${OUTLINE.cover * 100}%)`
      : `${STYLES[best.style].name} ו${STYLES[next.style].name} קרובים מדי (${Math.round(minCover(best) * 100)}% מול ${Math.round(minCover(next) * 100)}%)`;
  return {
    style: ok ? best.style : null, params: ok ? best.params : null, mean: best?.mean ?? null, cover: best?.cover ?? null, k: best?.k ?? 0,
    ranked: ranked.slice(0, 6).map((r) => ({ style: r.style, params: r.params, all: r.all, mean: r.mean, cover: r.cover, k: r.k })), why, ms: Date.now() - t0,
  };
}

// the way back from orientation k (a quarter turn back, k & 3 times, then the mirror undone)
const orientBack = (k) => ([x, y]) => { let p = [x, y]; for (let i = 0; i < (k & 3); i++) p = [p[1], -p[0]]; return k & 4 ? [-p[0], p[1]] : p; };

/**
 * The photo's holes on a style's die (holes.mjs; owner, 26.10.2026: the crash-lock blank's vents and the half-moon of its
 * tuck lock, "כדי שמחיר המבלט יכלול אותם"): the die at these sizes laid on the photo's outline in its best orientation
 * (SHAPE.confirm both ways, or no holes: they would land anywhere), each hole moved onto it - its centre by the die's size
 * against the photo's, its shape as measured - and read as a die maker's shape; those inside the die and clear of its own
 * cuts. Returns { size (the die's, mm), holes, cover, skipped: { shape, die } } or { holes: [], why }.
 */
export function holesOnStyle(shape, ref, style, params) {
  if (!shape?.holes?.length) return { holes: [], why: '' };
  let unit;
  try { unit = generateUnit(style, params); } catch (e) { return { holes: [], why: String(e.message || e) }; }
  const fit = agreement(ref, unit);
  if (!fit || minCover(fit) < SHAPE.confirm) return { holes: [], why: `הסכין של ${STYLES[style].name} לא מונחת על קו המתאר בתמונה (${Math.round(minCover(fit || { cover: [0, 0] }) * 100)}%)` };
  const { k } = fit, { mx, my } = unitCut(unit, k), back = orientBack(k);
  const [uw, uh] = k & 1 ? [unit.bbox.h, unit.bbox.w] : [unit.bbox.w, unit.bbox.h];
  const centre = ([x, y]) => back([((x - shape.w / 2) * uw) / shape.w + mx, ((y - shape.h / 2) * uh) / shape.h + my]);
  const found = [];
  let odd = 0;
  for (const hl of shape.holes) {
    const [cx, cy] = centre([hl.cx, hl.cy]);
    const f = fitHole(hl.ring.map(([x, y]) => { const [dx, dy] = back([x - hl.cx, y - hl.cy]); return [cx + dx, cy + dy]; }));
    if (f.shape) found.push(f); else odd++;
  }
  const on = photoHolesOn({ size: [unit.bbox.w, unit.bbox.h], holes: found }, unit.outline, unit.bbox, ownCuts(unit.geom, unit.outline));
  return { size: [r2(unit.bbox.w), r2(unit.bbox.h)], holes: on.holes, cover: fit.cover, skipped: { shape: odd, die: on.dropped } };
}

/** a unit's lines in the photo's frame (mm, the outline's box at 0, 0), as fitted in orientation k: [x1, y1, x2, y2] by role */
export function unitInShape(shape, unit, k, roles = ['crease', 'partial', 'perf']) {
  const tf = orient(k), { mx, my } = unitCut(unit, k);
  const at = ([x, y]) => { const [a, b] = tf([x, y]); return [r3(a - mx + shape.w / 2), r3(b - my + shape.h / 2)]; };
  const out = [];
  for (const g of unit.geom.filter((q) => roles.includes(q.role))) for (const s of flatten(g.cmds, 0.3)) out.push({ role: g.role, line: [...at([s[0], s[1]]), ...at([s[2], s[3]])] });
  return out;
}

// ---- the photo's outline against the model's answer (photo.mjs) ----

/** confirm: the model's style lies on the photo's outline this well (the smaller cover) and within `among` of the best
 *  style, and the photo confirms it; contradict: under this, a style the model called exact is not the photo's; grid:
 *  the model's described die lies on the photo's outline this well, or it is not the photo's blank (the backup model's
 *  6 x 5 grid on the crash-lock blank); folds: a style or a description lies this well before its folds go into a die
 *  traced from the photo; saidFolds: the model's style is not confirmed where the photo, able to tell, shows less of its
 *  folds than this (a tuck box whose outline the 4 corners also covers: the corners' folds are not in it) */
export const SHAPE = { confirm: 0.7, among: 0.05, contradict: 0.5, grid: 0.7, folds: 0.6, saidFolds: 0.45 };

const inside = (P, x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };

/**
 * What the photo's own outline says about the model's answer. sil: silhouette.mjs; answer: the model's JSON (overall,
 * style, L / W / D, blank); folds: structure.mjs matchFolds. Returns { ok, why } and, when ok: best (the style the
 * outline fits best, its params and cover), ranked, said (the model's style fitted to the outline), grid (how the
 * described die lies on it), folds (the folds' style there), trace (the die traced from the photo: outline, holes and the
 * folds of the description or of the nearest style, where they lie on the blank), scale, ms.
 */
export function shapeEvidence(sil, answer, folds = null) {
  const t0 = Date.now();
  if (!sil?.ok) return { ok: false, why: sil?.why || 'לא נקרא קו מתאר מהתמונה' };
  const overall = +answer?.overall?.w > 0 && +answer?.overall?.h > 0 ? [+answer.overall.w, +answer.overall.h] : null;
  if (!overall) return { ok: false, why: 'מידת הפריסה לא נקראה מהתמונה: אין לקו המתאר קנה מידה' };
  const shape = shapeMm(sil, overall);
  if (shape.error) return { ok: false, why: shape.error };
  const ref = prepareShape(shape);
  const named = STYLES[answer?.style] && (!STYLES[answer.style].hidden || STYLES[answer.style].photo) ? answer.style : null;
  const guess = named ? { style: named, L: answer.L, W: answer.W, D: answer.D } : null;
  const match = matchOutline(ref, { guess });
  const fitOf = (st, g) => match.ranked.find((r) => r.style === st) || (() => { try { return fitOutline(ref, st, g ? [g] : []); } catch { return null; } })();
  const said = named ? fitOf(named, guess) : null;
  const unitOf = (st, all) => { try { return generateUnit(st, all); } catch { return null; } };
  // the described die as the model drew it, at its own size
  let grid = null, gridUnit = null;
  if (answer?.blank?.cells?.length) {
    gridUnit = unitOf('photoBlank', { description: answer.blank });
    if (gridUnit) grid = agreement(ref, gridUnit);
  }
  let foldsFit = null;
  if (folds?.style && STYLES[folds.style]) { const u = unitOf(folds.style, folds.params); if (u) foldsFit = { style: folds.style, ...agreement(ref, u) }; }
  // the die traced from the photo: its outline and holes; the folds of the description when it lies on the photo, else
  // of the nearest style when it does, kept where they lie on the blank
  const best = match.ranked[0] || null;
  let photo = null, saidFolds = null;
  try { photo = photoDecision(sil, shape, match); } catch (e) { photo = { style: null, why: String(e.message || e) }; }
  if (said) { const r = match.ranked.find((x) => x.style === named) || said; try { saidFolds = seenShare(sil, shape, styleFolds(shape, named, r.all, r.k)); } catch { saidFolds = null; } }
  // the folds of the traced die: the description's when it lies on the photo; else the folds the photo itself shows
  // (silhouette.mjs foldLines: grooves along straight lines from the board's edge), two or more of them; else the nearest
  // style's when it lies on the photo
  let lines = [], from = '', perfs = [];
  const seen = photoFolds(sil, shape);
  if (grid && minCover(grid) >= SHAPE.folds) { lines = unitInShape(shape, gridUnit, grid.k); from = 'התיאור של המודל'; }
  else if (seen.length >= 2) {
    lines = seen.filter((l) => l.kind === 'crease').map((l) => ({ role: 'crease', line: l.line }));
    perfs = seen.filter((l) => l.kind === 'perf').map((l) => [l.line.slice(0, 2), l.line.slice(2)]);
    from = 'הקפלים שנראים בתמונה' + (seen.some((l) => l.mirrored) ? ' (וסימטריה)' : '');
  } else if (best && minCover(best) >= SHAPE.folds) { const u = unitOf(best.style, best.all); if (u) { lines = unitInShape(shape, u, best.k); from = STYLES[best.style].name; } }
  const on = (q) => inside(shape.outline, (q[0] + q[2]) / 2, (q[1] + q[3]) / 2);
  const trace = {
    // straight edges, not pixel steps: within 0.6 mm
    outline: simplifyRing(shape.outline, 0.6), holes: shape.holes.map((h) => simplifyRing(h.ring, 0.4)),
    creases: lines.filter((l) => l.role === 'crease' && on(l.line)).map((l) => l.line),
    partials: lines.filter((l) => l.role !== 'crease' && on(l.line)).map((l) => l.line), perfs, from,
  };
  const out = {
    ok: true, scale: shape.scale, off: shape.off, ...(shape.scaleFrom ? { scaleFrom: shape.scaleFrom } : {}), holes: shape.holes.length, seenFolds: seen.length,
    best: best ? { style: best.style, params: best.params, cover: best.cover, mean: best.mean } : null, decided: match.style, why: match.why,
    ranked: match.ranked.map((r) => ({ style: r.style, params: r.params, cover: r.cover, mean: r.mean })),
    said: said ? { style: named, params: said.params, cover: said.cover, mean: said.mean, folds: saidFolds } : null,
    photo: photo?.style ? { style: photo.style, params: photo.params, cover: photo.cover, folds: photo.folds, rivals: photo.rivals } : { style: null, why: photo?.why || '' },
    grid: grid ? { cover: grid.cover, mean: grid.mean } : null, folds: foldsFit ? { style: foldsFit.style, cover: foldsFit.cover, mean: foldsFit.mean } : null,
    trace, ms: Date.now() - t0,
  };
  // the photo's holes on the die of the style the answer settles on, at its sizes (photo.mjs readSuggestion); not part of
  // the answer's JSON
  Object.defineProperty(out, 'holesOn', { value: (style, params) => holesOnStyle(shape, ref, style, params), enumerable: false });
  return out;
}

// ---- the creases in the photo (owner, 25.10.2026: a box is recognised by its folds; 26.10.2026, of the crash lock:
// "אין סיבה שלא תזהה") ----

/** a crease piece is about this long (mm), looked for within `near` mm either side of where the die puts it (the outline fit
*  puts the folds within a few mm; the shorter the piece, the less its slant from the fit matters); seen when the brightness across it dips (a groove) or rises (a bead) by `dip` grey levels over a pixel or
 *  two, against both sides, and that well above the piece's own unevenness (`over` times) */
export const CREASE = { piece: 15, near: 5, dip: 1.2, over: 2.5 };

/**
 * Where a die's fold lines lie in the photo, are there creases? segs: lines in the photo's mm frame (shapeEvidence's
 * shape), each cut into pieces, laid back on the photo's own pixels (through the squaring) and the brightness across it
 * averaged along it - board pixels only (not the background, not a hole) and no pen ink (the handwritten sizes are blue).
 * Returns per piece { len (mm), seen: true | false | null (too little board to tell), dip, off (mm) }.
 */
export function creaseSupport(sil, shape, segs) {
  const img = sil?.img, board = sil?.board;
  if (!img || !board || !shape?.scale) return segs.map(() => ({ len: 0, seen: null }));
  const [sx, sy] = shape.scale, mmPx = (sx + sy) / 2, { x0, y0 } = shape.turn;
  const back = sil.square?.back || (([x, y]) => [x, y]);
  const toPx = ([x, y]) => back([x / sx + x0, y / sy + y0]);
  const { w: W, h: H, rgb } = img;
  const grey = (k) => { const r = rgb[k * 3], g = rgb[k * 3 + 1], b = rgb[k * 3 + 2], mx = Math.max(r, g, b); return mx && (mx - Math.min(r, g, b)) / mx > 0.3 ? NaN : (r + g + b) / 3; };
  const at = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return null;
    const k = j * W + i;
    if (!board[k] || !board[k + 1] || !board[k + W] || !board[k + W + 1]) return null;
    const fx = x - i, fy = y - j;
    return grey(k) * (1 - fx) * (1 - fy) + grey(k + 1) * fx * (1 - fy) + grey(k + W) * (1 - fx) * fy + grey(k + W + 1) * fx * fy;
  };
  const R = Math.max(4, Math.min(12, Math.round(CREASE.near / mmPx) + 2));
  const out = [];
  for (const q of segs) {
    const len = Math.hypot(q[2] - q[0], q[3] - q[1]);
    const n = Math.max(1, Math.round(len / CREASE.piece));
    for (let i = 0; i < n; i++) {
      const a = [q[0] + ((q[2] - q[0]) * i) / n, q[1] + ((q[3] - q[1]) * i) / n], b = [q[0] + ((q[2] - q[0]) * (i + 1)) / n, q[1] + ((q[3] - q[1]) * (i + 1)) / n];
      const p0 = toPx(a), p1 = toPx(b), L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (L < 6) { out.push({ len: len / n, seen: null }); continue; }
      const dx = (p1[0] - p0[0]) / L, dy = (p1[1] - p0[1]) / L, nx = -dy, ny = dx;
      const sum = new Float64Array(2 * R + 1), cnt = new Float64Array(2 * R + 1);
      let tried = 0, used = 0;
      // the middle of the piece (its ends meet other folds and cuts)
      for (let t = 0.12 * L; t <= 0.88 * L; t += 1) {
        tried++;
        const cx = p0[0] + dx * t, cy = p0[1] + dy * t, row = [];
        for (let o = -R; o <= R; o++) { const v = at(cx + nx * o, cy + ny * o); if (v == null || Number.isNaN(v)) break; row.push(v); }
        if (row.length !== 2 * R + 1) continue;
        used++;
        row.forEach((v, k) => { sum[k] += v; cnt[k]++; });
      }
      if (used < Math.max(8, 0.4 * tried)) { out.push({ len: len / n, seen: null }); continue; }
      const P = [...sum].map((v, k) => v / cnt[k]);
      const dips = [];
      for (let k = 2; k <= 2 * R - 2; k++) dips.push({ k, d: (P[k - 2] + P[k + 2]) / 2 - P[k] });
      const best = dips.reduce((m, x) => (Math.abs(x.d) > Math.abs(m.d) ? x : m));
      const rest = dips.filter((x) => Math.abs(x.k - best.k) > 2).map((x) => Math.abs(x.d)).sort((u, v) => u - v);
      const base = rest.length ? rest[Math.floor(rest.length / 2)] : 0;
      const seen = Math.abs(best.d) >= Math.max(CREASE.dip, CREASE.over * base) && Math.abs(best.k - R) * mmPx <= CREASE.near;
      out.push({ len: len / n, seen, dip: r2(best.d), off: r2((best.k - R) * mmPx) });
    }
  }
  return out;
}

/**
 * The folds the photo shows (silhouette.mjs foldLines), in the photo's mm frame: [{ line: [x1, y1, x2, y2], kind,
 * mirrored }]. A blank symmetric about an upright or a level axis (its outline mirrored covers itself, 85% both ways
 * within OUTLINE.tol) gets each fold's mirror too, where none was seen: a faint fold on one side, plain on the other
 * (the cone blank's left folds).
 */
export function photoFolds(sil, shape) {
  const [sx, sy] = shape.scale, { x0, y0 } = shape.turn, sq = sil.square?.at || ((p) => p);
  const mm = (p) => { const [x, y] = sq(p); return [r3((x - x0) * sx), r3((y - y0) * sy)]; };
  let found = [];
  try { found = foldLines(sil, (sx + sy) / 2).map((l) => ({ line: [...mm(l.a), ...mm(l.b)], kind: l.kind, mirrored: false })); } catch { return []; }
  if (!found.length) return found;
  const ref = prepareShape(shape), cx = shape.w / 2, cy = shape.h / 2;
  // the axis: the outline mirrored about its middle (and a little either side), its best
  let sym = null;
  for (const axis of ['x', 'y']) for (let d = -0.04; d <= 0.04001; d += 0.01) {
    const c = (axis === 'x' ? shape.w : shape.h) * (0.5 + d), flip = axis === 'x' ? ([x, y]) => [2 * c - x, y] : ([x, y]) => [x, 2 * c - y];
    // compared in place (no orientation search): the flipped outline over the outline itself
    const flipped = shape.outline.map(flip), segs = flipped.map((p, i) => [p[0] - cx, p[1] - cy, flipped[(i + 1) % flipped.length][0] - cx, flipped[(i + 1) % flipped.length][1] - cy]);
    const gi = new Near(segs);
    let a = 0, b = 0;
    for (const [x, y] of ref.s) if (gi.dist(x, y) <= OUTLINE.tol) a++;
    const fs2 = sample(segs);
    for (const [x, y] of fs2) if (ref.idx.dist(x, y) <= OUTLINE.tol) b++;
    const cover = Math.min(a / ref.s.length, b / fs2.length);
    if (cover >= 0.85 && (!sym || cover > sym.cover)) sym = { axis, c, cover, flip };
  }
  if (!sym) return found;
  const near = (p, q) => { const d = (u) => Math.hypot(u[2] - u[0], u[3] - u[1]), ang = (u) => Math.atan2(u[3] - u[1], u[2] - u[0]); let da = Math.abs(ang(p) - ang(q)) % Math.PI; da = Math.min(da, Math.PI - da); const mid = [(p[0] + p[2]) / 2, (p[1] + p[3]) / 2]; return da < (4 * Math.PI) / 180 && segDist(mid, q) <= 4 && d(p) > 0; };
  for (const f of [...found]) {
    const [a, b] = [sym.flip(f.line.slice(0, 2)), sym.flip(f.line.slice(2))], line = [...a, ...b];
    if (found.some((g) => near(line, g.line))) continue;
    if (!inside(shape.outline, (line[0] + line[2]) / 2, (line[1] + line[3]) / 2)) continue;
    found.push({ line: line.map(r3), kind: f.kind, mirrored: true });
  }
  return found;
}

/** a style's fold lines in the photo's mm frame, as fitted to the outline (orientation k) */
export function styleFolds(shape, style, all, k) {
  let u = null;
  try { u = generateUnit(style, all); } catch { return []; }
  return unitInShape(shape, u, k).map((l) => l.line);
}

const segDist = ([x, y], [a, b, c, d]) => { const vx = c - a, vy = d - b, L2 = vx * vx + vy * vy, t = L2 ? Math.max(0, Math.min(1, ((x - a) * vx + (y - b) * vy) / L2)) : 0; return Math.hypot(a + vx * t - x, b + vy * t - y); };
/** the share of fold lines the photo shows (by length, the pieces it cannot tell left out) and how many mm it could tell */
export function seenShare(sil, shape, segs) {
  const r = creaseSupport(sil, shape, segs).filter((p) => p.seen !== null);
  const total = r.reduce((t, p) => t + p.len, 0);
  return { share: total ? r2(r.filter((p) => p.seen).reduce((t, p) => t + p.len, 0) / total) : null, mm: Math.round(total) };
}

/**
 * The folds that tell two styles apart, looked for in the photo: each style's fold lines the other has not, both fitted
 * to the outline - farther from all of its lines than a crease is looked for (CREASE.near) and 2 mm more, or a line of
 * one would find the other's crease (the 1-2-3 bottom's own folds, 4 mm from the crash lock's, "seen" in its photo).
 * Returns { a, b } (seenShare of each one's own folds) and the shares of all their folds (allA, allB).
 */
export function foldsApart(sil, shape, A, B) {
  const fa = styleFolds(shape, A.style, A.all, A.k), fb = styleFolds(shape, B.style, B.all, B.k);
  const apart = CREASE.near + 2;
  const own = (F, G) => F.filter((q) => !G.some((g) => segDist([(q[0] + q[2]) / 2, (q[1] + q[3]) / 2], g) <= apart));
  return { a: seenShare(sil, shape, own(fa, fb)), b: seenShare(sil, shape, own(fb, fa)), allA: seenShare(sil, shape, fa), allB: seenShare(sil, shape, fb) };
}

/** the style by the photo alone: the outline's nearest style (SHAPE.confirm), `margin` ahead of the next one by its
 *  outline (another die maker's box of a near style comes closer: X2975, no style by its folds, 0.81 crash against 0.74
 *  the 1-2-3 bottom; AKK153278, the rolled tray, 0.93 the ear tray against 0.83; the owner's crash lock 0.75 against
 *  0.59), whose folds the photo shows (`all` of them, by length), and whose own folds - those a near rival has not - it
 *  shows (`own`) where it does not show the rival's own (`other`); `mm`: the folds the photo could tell, at least, for a
 *  measure to count; rivals: the styles within `near` of its outline cover */
export const ALONE = { margin: 0.12, all: 0.55, own: 0.6, other: 0.45, mm: 40, near: 0.2 };
/** one style's two dies (the 4 corners: glued corners, or gusset triangles - the hidden lid tray): the same outline, told
 *  apart by their folds alone */
const SIBLINGS = [['corners4', 'lidTray']];
const siblings = (a, b) => SIBLINGS.some((g) => g.includes(a) && g.includes(b));

/**
 * The style by the photo alone (owner, 26.10.2026: the crash lock, whatever the model says - "אין סיבה שלא תזהה"): the
 * outline's nearest style and its folds in the photo, against its near rivals' folds. match: matchOutline's answer.
 * Returns { style (or null), params, all, k, cover, folds (share), rivals: [{ style, own, other }], why }.
 */
export function photoDecision(sil, shape, match) {
  const [A, ...rest] = match?.ranked || [];
  if (!A) return { style: null, why: 'אף סגנון לא נבנה במידת הפריסה' };
  const name = STYLES[A.style].name;
  if (minCover(A) < SHAPE.confirm) return { style: null, why: `קו המתאר: הקרוב ביותר, ${name}, ${Math.round(minCover(A) * 100)}%` };
  const others = rest.filter((B) => !siblings(A.style, B.style)), next = others[0];
  if (next && minCover(A) - minCover(next) < ALONE.margin) return { style: null, why: `קו המתאר: ${name} ו${STYLES[next.style].name} קרובים מדי (${Math.round(minCover(A) * 100)}% מול ${Math.round(minCover(next) * 100)}%)` };
  const all = seenShare(sil, shape, styleFolds(shape, A.style, A.all, A.k));
  if (all.share === null || all.mm < ALONE.mm) return { style: null, why: 'הקיפולים לא נראים בתמונה' };
  if (all.share < ALONE.all) return { style: null, why: `רק ${Math.round(all.share * 100)}% מהקיפולים של ${name} נראים בתמונה` };
  // the near rivals (and a sibling, which only its folds tell apart): their own folds must not be in the photo
  const near = [...rest.filter((B) => siblings(A.style, B.style)), ...others.filter((B) => minCover(B) >= minCover(A) - ALONE.near)].slice(0, 3);
  const rivals = near.map((B) => ({ B, ap: foldsApart(sil, shape, A, B) }));
  for (const { B, ap } of rivals) {
    const ownOk = ap.a.mm < ALONE.mm ? !siblings(A.style, B.style) : ap.a.share >= ALONE.own;
    const otherOk = ap.b.mm < ALONE.mm || ap.b.share <= ALONE.other;
    if (!ownOk || !otherOk) return { style: null, why: `${name} ו${STYLES[B.style].name}: הקיפולים בתמונה לא מכריעים (${Math.round((ap.a.share ?? 0) * 100)}% מול ${Math.round((ap.b.share ?? 0) * 100)}%)` };
  }
  return {
    style: A.style, params: A.params, all: A.all, k: A.k, cover: A.cover, folds: all.share,
    rivals: rivals.map(({ B, ap }) => ({ style: B.style, cover: B.cover, own: ap.a.share, other: ap.b.share })), why: '',
  };
}
