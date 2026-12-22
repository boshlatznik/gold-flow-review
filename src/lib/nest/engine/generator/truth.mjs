// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// The truth from a die maker's file: which generator style reproduces the die, and with which main
// sizes. Used to check photo suggestions after the fact (never before: the photo is analysed first).
//
// A style is fitted by varying its main sizes (L, W, D ...; not the caliper) until the generated die
// lies on the die maker's lines: mean distance, both ways, between the outlines and between the creases,
// after the best of 8 orientations and centring. The best style under `maxMean` (1 mm) is the truth;
// otherwise the die is "none" (not one of the styles).
//
// Structure match (owner, 23.10.2026: "תוסיף התאמה"): another die maker's die of the same box folds the same way but
// draws its cut details his own way (a taller or arched tuck, other notches, other flap ends: JobData DOT156792 against
// the lid tray, 1.27 mm). When no style fits within maxMean, the nearest styles are fitted again on their folds alone,
// and a style whose folds lie on the die's folds (both ways), at the die's size, is a structure match: same box, other
// cut details. Never by the mean alone: X0856 (a tuck box with a lock tongue) is nearer the mailer (2.09) than the tuck
// (2.20) by the mean, and its folds tell them apart.
import { analyze } from '../pipeline.mjs';
import { STYLES, generateUnit } from './index.mjs';
import { flatten, polygonBBox } from '../geom.mjs';
import { SegIndex } from '../raster.mjs';

const CAP = 6; // mm: a sample farther than this from the other die counts as CAP
const STEP = 1.5; // mm between samples

// the folds: creases, reverse creases, partial cuts and perforations (owner, 25.10.2026: "חיתוך חלקי ופרפורציה נספרים
// כקפלים" - the tort's gusset diagonals are partial cuts, a one-colour die such as METUKA's draws the same folds as
// creases); the knife: the outline only, so windows, holes and slots never count
const FOLD_ROLES = new Set(['crease', 'rcrease', 'partial', 'perf']);
function unitSegs(u) {
  const P = u.outline;
  const cut = P.map((p, i) => [p[0], p[1], P[(i + 1) % P.length][0], P[(i + 1) % P.length][1]]);
  const crease = [], creaseIds = [];
  u.geom.filter((g) => FOLD_ROLES.has(g.role)).forEach((g, i) => { for (const q of flatten(g.cmds, 0.1)) { crease.push(q); creaseIds.push(i); } });
  return { cut, crease, creaseIds };
}

function sample(segs, step = STEP) {
  const out = [];
  for (const [x1, y1, x2, y2] of segs) {
    const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / step));
    for (let k = 0; k < n; k++) out.push([x1 + ((x2 - x1) * k) / n, y1 + ((y2 - y1) * k) / n]);
  }
  return out;
}

const segBox = (segs) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of segs) { x0 = Math.min(x0, s[0], s[2]); x1 = Math.max(x1, s[0], s[2]); y0 = Math.min(y0, s[1], s[3]); y1 = Math.max(y1, s[1], s[3]); }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
};

// The main direction of a die's lines (degrees, -45..45): length-weighted angles modulo 90°, refined on the long lines
// near the peak, as tools/template-from-die.mjs does.
function mainAngle(segs) {
  const all = segs.map(([x1, y1, x2, y2]) => ({ L: Math.hypot(x2 - x1, y2 - y1), a: ((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI % 90 + 90) % 90 }));
  const hist = new Map();
  for (const q of all) { const k = Math.round(q.a * 2) / 2; hist.set(k, (hist.get(k) || 0) + q.L); }
  if (!hist.size) return 0;
  let ang = [...hist].sort((a, b) => b[1] - a[1])[0][0];
  const off = (a) => ((a - ang + 45) % 90 + 90) % 90 - 45;
  const near = all.filter((q) => q.L > 30 && Math.abs(off(q.a)) < 2);
  if (near.length) ang += near.reduce((t, q) => t + off(q.a) * q.L, 0) / near.reduce((t, q) => t + q.L, 0);
  return ang > 45 ? ang - 90 : ang;
}

// Starting sizes read off the die's own folds (owner, 23.10.2026, JobData family 14: a tuck box 4 x 130 wide and 290
// high was fitted from the style's default, 80 x 40 x 120, and stopped at a body of 146). Long straight folds of one
// direction, grouped by position: their spacings are the panels (a tube's L and W alternate, a tray's base sits
// between its walls), the length most of them share is the body or the base. One guess per reading, both directions.
function creaseGuesses(crease) {
  const out = [];
  for (const vert of [true, false]) {
    const lines = crease.filter(([a, b, c, d]) => (vert ? Math.abs(c - a) < 0.5 : Math.abs(d - b) < 0.5) && Math.hypot(c - a, d - b) > 25)
      .map(([a, b, c, d]) => (vert ? { at: (a + c) / 2, lo: Math.min(b, d), hi: Math.max(b, d) } : { at: (b + d) / 2, lo: Math.min(a, c), hi: Math.max(a, c) }))
      .sort((p, q) => p.at - q.at);
    const groups = [];
    for (const l of lines) {
      const g = groups.at(-1);
      if (g && l.at - g.at < 1.5) { g.lo = Math.min(g.lo, l.lo); g.hi = Math.max(g.hi, l.hi); } else groups.push({ ...l });
    }
    const span = Math.max(0, ...groups.map((g) => g.hi - g.lo));
    const main = groups.filter((g) => g.hi - g.lo > 0.6 * span);
    if (main.length < 2) continue;
    const gaps = main.slice(1).map((g, i) => g.at - main[i].at).filter((v) => v > 5);
    const lens = main.map((g) => g.hi - g.lo).sort((a, b) => a - b), D = lens[Math.floor(lens.length / 2)];
    if (main.length >= 4) {
      // a tube: glue fold and three panel folds (or more); the panels alternate L, W
      const odd = gaps.filter((_, i) => i % 2 === 0), even = gaps.filter((_, i) => i % 2 === 1);
      const avg = (v) => v.reduce((t, x) => t + x, 0) / v.length;
      if (odd.length && even.length) out.push({ L: r2(Math.max(avg(odd), avg(even))), W: r2(Math.min(avg(odd), avg(even))), D: r2(D) });
      // a tray: walls, base, walls (the outer gaps the walls, the middle one the base)
      if (gaps.length >= 3) {
        const mid = gaps[Math.floor(gaps.length / 2)], wall = Math.min(gaps[0], gaps.at(-1));
        out.push({ L: r2(mid), W: r2(D - 2 * wall > 5 ? D - 2 * wall : D), D: r2(wall) });
      }
    } else if (main.length === 2 || main.length === 3) {
      // a base between two walls' folds: the base one way, the folds' length the other
      out.push({ L: r2(gaps[Math.floor(gaps.length / 2)] || gaps[0]), W: r2(D), D: r2(Math.min(...gaps)) });
    }
  }
  return out.filter((g) => g.L > 5 && g.W > 5 && g.D > 3).slice(0, 4);
}

// a die maker's unit, prepared once: its lines, samples and indexes
// (Claude for the owner, 22.10.2026: dies drawn turned, such as the JobData BIO burger boxes at 45°, are first turned
// to their main direction; a die already square to the axes, within half a degree, is left exactly as it was)
export function prepareRef(unit) {
  let { cut, crease, creaseIds } = unitSegs(unit);
  const ang = mainAngle(cut.concat(crease));
  if (Math.abs(ang) > 0.5) {
    const th = (-ang * Math.PI) / 180, cs = Math.cos(th), sn = Math.sin(th);
    const rot = (segs) => segs.map(([a, b, c, d]) => [cs * a - sn * b, sn * a + cs * b, cs * c - sn * d, sn * c + cs * d]);
    cut = rot(cut); crease = rot(crease);
  }
  const box = segBox(cut);
  const mv = (segs) => segs.map(([a, b, c, d]) => [a - box.cx, b - box.cy, c - box.cx, d - box.cy]);
  const c = mv(cut), k = mv(crease);
  return { cut: c, crease: k, creaseIds, folds: foldLines(k, creaseIds), sCut: sample(c), sCrease: sample(k), iCut: new SegIndex(c, CAP), iCrease: k.length ? new SegIndex(k, CAP) : null, w: box.w, h: box.h, guesses: creaseGuesses(k) };
}

// 8 orientations of a point around the origin (rotations of 90° times mirror)
const orient = (k) => ([x, y]) => { let p = k & 4 ? [-x, y] : [x, y]; for (let i = 0; i < (k & 3); i++) p = [-p[1], p[0]]; return p; };

function genSegs(unit, k) {
  const { cut, crease, creaseIds } = unitSegs(unit);
  const tf = orient(k);
  const t = (segs) => segs.map(([a, b, c, d]) => [...tf([a, b]), ...tf([c, d])]);
  const c = t(cut), e = t(crease), box = segBox(c);
  const mv = (segs) => segs.map(([a, b, cc, d]) => [a - box.cx, b - box.cy, cc - box.cx, d - box.cy]);
  return { cut: mv(c), crease: mv(e), creaseIds };
}

const near = (idx, x, y) => { if (!idx) return CAP; const p = idx.nearest(x, y, CAP); return p ? Math.hypot(p[0] - x, p[1] - y) : CAP; };

// mean distance (mm) between a generated unit and the prepared reference, in orientation k
// coarse: samples three times as far apart, for ranking the styles at a quick look
export function deviation(ref, unit, k, coarse = false) {
  const g = genSegs(unit, k);
  const giCut = new SegIndex(g.cut, CAP), giCrease = g.crease.length ? new SegIndex(g.crease, CAP) : null;
  const st = coarse ? 3 : 1, step = STEP * st;
  let sum = 0, n = 0;
  for (const [x, y] of sample(g.cut, step)) { sum += near(ref.iCut, x, y); n++; }
  for (const [x, y] of sample(g.crease, step)) { sum += near(ref.iCrease, x, y); n++; }
  for (let i = 0; i < ref.sCut.length; i += st) { sum += near(giCut, ref.sCut[i][0], ref.sCut[i][1]); n++; }
  for (let i = 0; i < ref.sCrease.length; i += st) { sum += near(giCrease, ref.sCrease[i][0], ref.sCrease[i][1]); n++; }
  return n ? sum / n : CAP;
}

// the shift that lines the generated folds up on the die's folds (a few rounds of moving by the mean offset to the nearest
// fold): a tuck or glue flap of another size moves the blank's centre, and with it every fold, by half the difference
function foldShift(ref, g) {
  if (!ref.iCrease || !g.crease.length) return [0, 0];
  const pts = sample(g.crease);
  let sx = 0, sy = 0;
  for (let it = 0; it < 6; it++) {
    let dx = 0, dy = 0, n = 0;
    for (const [x, y] of pts) { const p = ref.iCrease.nearest(x + sx, y + sy, CAP); if (p) { dx += p[0] - x - sx; dy += p[1] - y - sy; n++; } }
    if (!n) break;
    sx += dx / n; sy += dy / n;
    if (Math.hypot(dx / n, dy / n) < 0.02) break;
  }
  return [sx, sy];
}
const shifted = (g, [sx, sy]) => {
  const mv = (segs) => segs.map(([a, b, c, d]) => [a + sx, b + sy, c + sx, d + sy]);
  return { cut: mv(g.cut), crease: mv(g.crease), creaseIds: g.creaseIds };
};
const foldAligned = (ref, unit, k) => { const g = genSegs(unit, k); return shifted(g, foldShift(ref, g)); };

// mean distance (mm) between the creases only, both ways, the dies lined up on their folds (the fit on the folds)
// (with a light pull towards the die's blank size, 0.05 per mm: the folds alone leave a wall height free where only
// short slanted folds show it, JobData MY166919)
function foldDeviation(ref, unit, k) {
  const g = foldAligned(ref, unit, k), b = segBox(g.cut);
  return foldDev(ref, g) + 0.05 * (Math.abs(b.w - ref.w) + Math.abs(b.h - ref.h)) / 2;
}
function foldDev(ref, g) {
  const gi = g.crease.length ? new SegIndex(g.crease, CAP) : null;
  let sum = 0, n = 0;
  for (const [x, y] of sample(g.crease)) { sum += near(ref.iCrease, x, y); n++; }
  for (const [x, y] of ref.sCrease) { sum += near(gi, x, y); n++; }
  return n ? sum / n : CAP;
}

/** a structure match (owner, 25.10.2026: "זיהוי לפי קפלים ... מספר הקפלים והזוויות שלהם, לפחות 85% בשני הכיוונים ...
 *  קו הסכין באחוז נמוך יותר"): 85% of each side's folds, by count, lying on a fold of the other at the same angle;
 *  85% of each side's fold length within 2.5 mm of the other's; the folds within 1.5 mm on the mean; the knife (the
 *  outline only: windows, holes and slots never count) at a lower share, 40% of each side's outline within 3 mm of the
 *  other's (METUKA against the tort: 45%, its front scalloped, half-moons in its lid); the blank within 6% each way */
export const STRUCTURE = { foldMean: 1.5, cover: 0.85, count: 0.85, tol: 2.5, cutCover: 0.4, cutTol: 3, size: 0.06 };

// The folds as lines: each fold path split where it turns (over 15°), its straight runs joined with the collinear runs
// they continue (gaps up to 3 mm: a dashed fold, a fold broken by a notch or a slit), curved runs kept as drawn; folds
// under 8 mm left out. Each fold: its segments (with their directions) and its length.
const FOLD_MIN = 8, JOIN_GAP = 3, TURN = 15, SAME_ANGLE = 8, ON_FOLD = 0.6;
const dirOf = ([a, b, c, d]) => (((Math.atan2(d - b, c - a) * 180) / Math.PI) % 180 + 180) % 180;
const angGap = (p, q) => { const d = Math.abs(p - q) % 180; return Math.min(d, 180 - d); };
function foldLines(segs, ids) {
  const paths = new Map();
  segs.forEach((q, i) => { const id = ids ? ids[i] : i; if (!paths.has(id)) paths.set(id, []); paths.get(id).push(q); });
  const runs = [];
  for (const p of paths.values()) {
    let run = [];
    for (const q of p) {
      if (Math.hypot(q[2] - q[0], q[3] - q[1]) < 1e-6) continue;
      if (run.length && angGap(dirOf(run.at(-1)), dirOf(q)) > TURN) { runs.push(run); run = []; }
      run.push(q);
    }
    if (run.length) runs.push(run);
  }
  const lines = [], bent = [];
  for (const r of runs) {
    const [x1, y1] = [r[0][0], r[0][1]], [x2, y2] = [r.at(-1)[2], r.at(-1)[3]], L = Math.hypot(x2 - x1, y2 - y1);
    const off = (x, y) => (L > 1e-9 ? Math.abs((x - x1) * (y2 - y1) - (y - y1) * (x2 - x1)) / L : 0);
    if (L > 1e-9 && r.every(([a, b, c, d]) => off(a, b) < 0.3 && off(c, d) < 0.3)) lines.push([x1, y1, x2, y2]); else bent.push(r);
  }
  // join collinear lines (longest first)
  lines.sort((p, q) => Math.hypot(q[2] - q[0], q[3] - q[1]) - Math.hypot(p[2] - p[0], p[3] - p[1]));
  const joined = [];
  for (const q of lines) {
    const dq = dirOf(q);
    const f = joined.find((g) => {
      if (angGap(g.dir, dq) > 0.5) return false;
      const ux = Math.cos((g.dir * Math.PI) / 180), uy = Math.sin((g.dir * Math.PI) / 180);
      const perp = (x, y) => Math.abs((x - g.ox) * -uy + (y - g.oy) * ux);
      if (perp(q[0], q[1]) > 0.4 || perp(q[2], q[3]) > 0.4) return false;
      const t1 = (q[0] - g.ox) * ux + (q[1] - g.oy) * uy, t2 = (q[2] - g.ox) * ux + (q[3] - g.oy) * uy;
      return Math.min(t1, t2) <= g.t1 + JOIN_GAP && Math.max(t1, t2) >= g.t0 - JOIN_GAP;
    });
    if (f) {
      const ux = Math.cos((f.dir * Math.PI) / 180), uy = Math.sin((f.dir * Math.PI) / 180);
      const t1 = (q[0] - f.ox) * ux + (q[1] - f.oy) * uy, t2 = (q[2] - f.ox) * ux + (q[3] - f.oy) * uy;
      f.t0 = Math.min(f.t0, t1, t2); f.t1 = Math.max(f.t1, t1, t2); f.segs.push(q);
    } else {
      const ux = Math.cos((dq * Math.PI) / 180), uy = Math.sin((dq * Math.PI) / 180);
      const tb = (q[2] - q[0]) * ux + (q[3] - q[1]) * uy; // the far end along the fold's direction (either way round)
      joined.push({ dir: dq, ox: q[0], oy: q[1], t0: Math.min(0, tb), t1: Math.max(0, tb), segs: [q] });
    }
  }
  const len = (ss) => ss.reduce((t, q) => t + Math.hypot(q[2] - q[0], q[3] - q[1]), 0);
  return [...joined.map((g) => ({ segs: g.segs, len: g.t1 - g.t0 })), ...bent.map((r) => ({ segs: r, len: len(r) }))].filter((f) => f.len >= FOLD_MIN);
}
// the share of A's folds that lie on B's: a fold of A matches when ON_FOLD of its length (samples every 1.5 mm, each
// with its segment's direction) lies within tol of a segment of B at the same angle (SAME_ANGLE°)
// a grid of B's fold segments (cells of tol), for the counts: a sample looks only at the segments of its own and the
// eight neighbouring cells
function foldIndex(B, tol) {
  const segs = B.flatMap((f) => f.segs.map((q) => ({ q, dir: dirOf(q) }))), grid = new Map();
  segs.forEach(({ q }, i) => {
    const x0 = Math.floor(Math.min(q[0], q[2]) / tol), x1 = Math.floor(Math.max(q[0], q[2]) / tol);
    const y0 = Math.floor(Math.min(q[1], q[3]) / tol), y1 = Math.floor(Math.max(q[1], q[3]) / tol);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x + ',' + y; let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(i); }
  });
  return { segs, grid, tol };
}
function onFold(ix, x, y, dq) {
  const { segs, grid, tol } = ix, cx = Math.floor(x / tol), cy = Math.floor(y / tol);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const c = grid.get(cx + dx + ',' + (cy + dy));
    if (!c) continue;
    for (const i of c) {
      const { q, dir } = segs[i];
      if (angGap(dir, dq) > SAME_ANGLE) continue;
      const vx = q[2] - q[0], vy = q[3] - q[1], L2 = vx * vx + vy * vy, u = L2 ? Math.max(0, Math.min(1, ((x - q[0]) * vx + (y - q[1]) * vy) / L2)) : 0;
      if (Math.hypot(q[0] + vx * u - x, q[1] + vy * u - y) <= tol) return true;
    }
  }
  return false;
}
function foldCount(A, B, tol, ixB = null) {
  if (!A.length) return B.length ? 0 : 1;
  const ix = ixB || foldIndex(B, tol);
  let matched = 0;
  for (const f of A) {
    let on = 0, n = 0;
    for (const q of f.segs) {
      const dq = dirOf(q);
      for (const [x, y] of sample([q])) { n++; if (onFold(ix, x, y, dq)) on++; }
    }
    if (n && on >= ON_FOLD * n) matched++;
  }
  return matched / A.length;
}
/** an exact fit: the mean within maxMean, and 85% of each side's fold length within 2.5 mm of the other's */
const EXACT_COVER = 0.85;
/** ... and the outline within 1.5 mm on the mean, lined up on the folds (AKK153278 against the rolled tray: the folds
 *  agree, its long walls end in wide corner flaps the rolled tray has not; 0.9 on the mean of everything) */
const EXACT_CUT = 1.5;

/** how a generated unit's structure sits on the reference, in orientation k */
export function structureOf(ref, unit, k) {
  const g = foldAligned(ref, unit, k);
  const gi = g.crease.length ? new SegIndex(g.crease, CAP) : null, gc = new SegIndex(g.cut, CAP);
  const share = (pts, idx) => (pts.length ? pts.filter(([x, y]) => near(idx, x, y) <= STRUCTURE.tol).length / pts.length : 0);
  let cs = 0, cn = 0;
  for (const [x, y] of sample(g.cut)) { cs += near(ref.iCut, x, y); cn++; }
  for (const [x, y] of ref.sCut) { cs += near(gc, x, y); cn++; }
  const b = segBox(g.cut);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const ours = foldLines(g.crease, g.creaseIds), die = ref.folds || foldLines(ref.crease, ref.creaseIds);
  const cutShare = (pts, idx) => (pts.length ? pts.filter(([x, y]) => near(idx, x, y) <= STRUCTURE.cutTol).length / pts.length : 0);
  const m = {
    foldMean: r3(foldDev(ref, g)), coverDie: r3(share(ref.sCrease, gi)), coverOurs: r3(share(sample(g.crease), ref.iCrease)),
    countDie: r3(foldCount(die, ours, STRUCTURE.tol)), countOurs: r3(foldCount(ours, die, STRUCTURE.tol, ref.foldIndex || (ref.foldIndex = foldIndex(die, STRUCTURE.tol)))), folds: [die.length, ours.length],
    cutMean: r3(cn ? cs / cn : CAP), cutCover: r3(Math.min(cutShare(ref.sCut, gc), cutShare(sample(g.cut), ref.iCut))),
    sizeErr: r3(Math.max(Math.abs(b.w - ref.w) / ref.w, Math.abs(b.h - ref.h) / ref.h)),
  };
  m.ok = m.foldMean <= STRUCTURE.foldMean && m.coverDie >= STRUCTURE.cover && m.coverOurs >= STRUCTURE.cover
    && m.countDie >= STRUCTURE.count && m.countOurs >= STRUCTURE.count && m.cutCover >= STRUCTURE.cutCover && m.sizeErr <= STRUCTURE.size;
  return m;
}

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * Fits one style to a prepared reference. guesses: [{ L, W, D, ... }] starting points (for example the
 * models' answers); without any, the style's defaults scaled to the die's area.
 * Returns { style, params, mean, k } (mean = mean distance in mm).
 */
// (Claude for the owner, 22.10.2026: each style is fitted once per board it is built for, duplex / E / B, at that
// board's thickness; the best board is part of the answer. The material is a choice, never a size to tune.)
// quick: a coarse look for ranking the styles (the style's first board, the two best starts, steps down to 2 mm)
// fast: the big steps of the descent on coarse samples, the small ones fine (for the styles found by the quick look)
export function fitStyle(ref, style, guesses = [], { quick = false, fast = false } = {}) {
  const s = STYLES[style];
  if (!s) throw new Error(`unknown style ${style}`);
  let boards = s.materials && s.params.some((p) => p.key === 'material') ? s.materials : [null];
  if (quick) boards = boards.slice(0, 1);
  let best = null;
  // a style may name other shapes of itself to try (the double-wall tray with straight walls: flare 0)
  const variants = [{}, ...(s.fitVariants || [])];
  for (const m of boards) for (const extra of variants) {
    const r = fitBoard(ref, style, guesses, m, extra, 'all', null, quick, fast);
    r.board = m; r.extra = extra;
    if (!best || r.mean < best.mean - 1e-6) best = r;
  }
  return best;
}

function fitBoard(ref, style, guesses, material, extra = {}, mode = 'all', from = null, quick = false, fast = false) {
  const dev = mode === 'folds' ? foldDeviation : quick ? (r, u, k) => deviation(r, u, k, true) : deviation; // mode: 'all' | 'details' | 'folds' | 'polish' (details, short steps)
  const s = STYLES[style];
  const keys = s.params.filter((p) => p.main && p.key !== 'caliper' && p.type !== 'choice').map((p) => p.key);
  // 'details' / 'folds' (from a fit): the secondary sizes too, from the values the style resolved at that fit
  if (mode !== 'all' && from) {
    let u = null;
    try { u = generateUnit(style, from); } catch { u = null; }
    from = { ...from };
    for (const p of s.params) {
      if (p.main || p.key === 'caliper' || p.type === 'choice' || (p.min === 0 && p.max === 1) || p.key in extra) continue;
      const v = Number(from[p.key] ?? u?.resolved?.[p.key]);
      if (v > 0) { from[p.key] = v; keys.push(p.key); }
    }
  }
  const base = Object.fromEntries(s.params.filter((p) => p.def != null).map((p) => [p.key, p.def]));
  if (material) { base.material = material; if (material !== s.materials[0]) delete base.caliper; }
  Object.assign(base, extra);
  const tryUnit = (p) => { try { return generateUnit(style, p); } catch { return null; } };
  const starts = [];
  for (const g of guesses) {
    const p = { ...base };
    for (const key of keys) if (Number(g?.[key]) > 0) p[key] = Number(g[key]);
    if (keys.every((key) => Number(p[key]) > 0)) starts.push(p);
  }
  const u0 = from ? null : tryUnit(base);
  if (from) starts.push({ ...from });
  if (u0) {
    const f = Math.sqrt((ref.w * ref.h) / (u0.bbox.w * u0.bbox.h));
    starts.push(Object.fromEntries(Object.entries(base).map(([key, v]) => [key, keys.includes(key) ? r2(v * f) : v])));
    // the same with L and W the other way round (a die drawn turned can lock the descent on the wrong pairing)
    if (keys.includes('L') && keys.includes('W')) { const q = starts[starts.length - 1]; starts.push({ ...q, L: q.W, W: q.L }); }
    // a die much longer or much squarer than the style's default (a long tray of 60 x 200 against a square one of
    // 104 x 109, JobData MY177680): L and W stretched apart to the die's proportions, both ways round
    const ar = (a, b) => Math.max(a, b) / Math.min(a, b), k2 = ar(ref.w, ref.h) / ar(u0.bbox.w, u0.bbox.h);
    if (keys.includes('L') && keys.includes('W') && (k2 > 1.4 || k2 < 1 / 1.4)) {
      const q = starts[starts.length - 2], k = Math.sqrt(k2);
      starts.push({ ...q, L: r2(q.L * k), W: r2(q.W / k) }, { ...q, L: r2(q.L / k), W: r2(q.W * k) });
    }
    // the sizes read off the die's folds, after the others (a start never makes a fit worse: the best one is kept)
    for (const g of ref.guesses || []) {
      const p = { ...base };
      for (const key of keys) if (Number(g[key]) > 0) p[key] = Number(g[key]);
      if (keys.every((key) => Number(p[key]) > 0)) starts.push(p);
    }
  }
  let best = null;
  let list = starts.slice(0, 8);
  if (quick || fast) {
    // the starts that already lie closest (2 at a quick look, 3 in a fast fit), each in its best orientation
    const score = (p) => { const u = tryUnit(p); if (!u) return Infinity; let v = Infinity; for (let kk = 0; kk < 8; kk++) v = Math.min(v, deviation(ref, u, kk, true)); return v; };
    list = list.map((p) => [p, score(p)]).sort((a, b) => a[1] - b[1]).slice(0, quick ? 2 : 3).map(([p]) => p);
  }
  // the last refit in full ('polish', after the folds) starts near its answer; the others may have far to go
  const steps = quick ? [16, 8, 4, 2] : mode === 'polish' ? [4, 2, 1, 0.5, 0.25, 0.1, 0.05] : [16, 8, 4, 2, 1, 0.5, 0.25, 0.1, 0.05];
  for (const start of list) {
    let p = start, u = tryUnit(p);
    if (!u) continue;
    // orientation from the starting shape; re-checked after the descent
    for (let round = 0; round < 2; round++) {
      let k = 0, v = Infinity;
      for (let kk = 0; kk < 8; kk++) { const d = dev(ref, u, kk); if (d < v) { v = d; k = kk; } }
      let coarse = fast;
      if (coarse) v = deviation(ref, u, k, true);
      for (const step of steps) {
        if (coarse && step < 2) { coarse = false; v = dev(ref, u, k); }
        const dv = coarse ? (r, uu, kk) => deviation(r, uu, kk, true) : dev;
        for (let guard = 0, moved = true; moved && guard < 40; guard++) {
          moved = false;
          for (const key of keys) for (const d of [step, -step]) {
            const q = { ...p, [key]: r2(p[key] + d) };
            if (q[key] <= 1) continue;
            const uq = tryUnit(q);
            if (!uq) continue;
            const dq = dv(ref, uq, k);
            if (dq < v - 1e-6) { p = q; u = uq; v = dq; moved = true; }
          }
        }
      }
      const res = { style, params: { ...extra, ...Object.fromEntries(keys.map((key) => [key, p[key]])), ...(material ? { material } : {}) }, all: p, mean: Math.round(v * 1000) / 1000, k };
      if (!best || res.mean < best.mean) best = res;
      // stop when no other orientation does better with the fitted sizes
      let better = false;
      for (let kk = 0; kk < 8; kk++) if (kk !== k && dev(ref, u, kk) < v - 0.01) better = true;
      if (!better || quick) break;
    }
  }
  return best || { style, params: null, mean: CAP, k: 0 };
}

/** a style's fit fitted again with its secondary sizes too (tuck, glue flap, flaps): the die maker's own choices */
export function fitDetails(ref, fit, polish = false) {
  if (!fit?.all) return null;
  const r = fitBoard(ref, fit.style, [], fit.board, fit.extra || {}, polish ? 'polish' : 'details', fit.all);
  if (!r.all) return null;
  r.board = fit.board; r.extra = fit.extra;
  return r;
}

/** a style's fit fitted again on its folds alone, from where the full fit ended; with its structure measures */
export function fitFolds(ref, fit) {
  if (!fit?.all) return null;
  const r = fitBoard(ref, fit.style, [], fit.board, fit.extra || {}, 'folds', fit.all);
  r.board = fit.board; r.extra = fit.extra;
  if (!r.all) return null;
  let u = null;
  try { u = generateUnit(fit.style, r.all); } catch { return null; }
  return { style: fit.style, params: r.params, all: r.all, foldMean: r.mean, k: r.k, board: fit.board, extra: fit.extra, structure: structureOf(ref, u, r.k) };
}

/**
 * A die maker's file (PDF or CF2 bytes), read once: its unit and the prepared reference for dieTruth and for
 * scoring answers (calibration.mjs). roles: { color: 'cut' | 'crease' } when the file's colours are not the usual.
 */
export async function loadDie(bytes, roles = null) {
  const job = await analyze(bytes, roles);
  // the box is the largest unit (a file may carry small inserts, or the same unit twice ungrouped)
  const unit = [...job.types].sort((a, b) => b.area - a.area)[0];
  if (!unit) throw new Error('לא נמצאה יחידה בקובץ הסכין');
  return {
    unit, ref: prepareRef(unit), size: [r2(unit.bbox.w), r2(unit.bbox.h)], ups: unit.count || 1,
    warning: job.types.length > 1 ? `בקובץ ${job.types.length} סוגי יחידות; נבדקה הגדולה` : '',
  };
}

/**
 * The truth of a die maker's file: bytes (PDF or CF2) or a loadDie() result.
 *   expectStyle: the style the user says it is (fitted alone; 'none' or empty = try every style)
 *   guesses: starting sizes, for example the models' answers [{ style, L, W, D }]
 * Returns { style ('none' when nothing fits), match ('exact' | 'structure' | 'none'), params, mean, size: [w, h],
 *   fits: [{ style, mean, params }], structure (the measures of a structure match), note, conflict, ms } - conflict: the
 *   user said 'none' but a style fits, or named a style that does not fit.
 * A structure match names the style and its sizes from the folds; mean stays the full fit's mean.
 */
export async function dieTruth(input, { expectStyle = '', guesses = [], styles = Object.keys(STYLES), maxMean = 1.0, roles = null } = {}) {
  const t0 = Date.now();
  const die = input?.ref ? input : await loadDie(input, roles);
  const named = expectStyle && expectStyle !== 'none' && STYLES[expectStyle];
  const cands = named ? [expectStyle] : styles.filter((s) => STYLES[s] && !STYLES[s].hidden);
  const gs = (st) => guesses.filter((g) => !g?.style || g.style === st);
  // every style at a quick look, then the 3 nearest in full (a named style is fitted in full alone, as before)
  let fits;
  if (named || cands.length <= 3) fits = cands.map((st) => fitStyle(die.ref, st, gs(st)));
  else {
    const quick = cands.map((st) => fitStyle(die.ref, st, gs(st), { quick: true })).sort((a, b) => a.mean - b.mean);
    fits = [...quick.slice(0, 3).map((q) => fitStyle(die.ref, q.style, gs(q.style), { fast: true })), ...quick.slice(3)];
  }
  fits.sort((a, b) => a.mean - b.mean);
  // an exact fit needs its folds to agree too, both ways (owner, 23.10.2026: AKK153278, a cover with double end walls,
  // came within 0.79 mm of the single-wall ear tray on the mean, with a third of its folds matching nothing)
  const agree = (f) => { try { const m = structureOf(die.ref, generateUnit(f.style, f.all), f.k); return m.coverDie >= EXACT_COVER && m.coverOurs >= EXACT_COVER && m.countDie >= STRUCTURE.count && m.countOurs >= STRUCTURE.count && m.cutMean <= EXACT_CUT; } catch { return false; } };
  const firstOk = fits.findIndex((f) => f.all && f.mean <= maxMean && agree(f));
  if (firstOk > 0) fits.unshift(...fits.splice(firstOk, 1));
  let best = fits[0];
  let ok = firstOk >= 0;
  // no exact fit: the nearest styles (up to 2, within 4 mm), each from where its fit ended and with L and W the other
  // way round (a fit can lock on the wrong pairing: the long ear tray MY176651), are fitted again with their secondary
  // sizes (the die maker's tuck, glue flap, flaps), then on their folds alone, then in full again from the folds. Within
  // maxMean that is an exact fit; otherwise the best that passes the structure test is a structure match.
  let st = null;
  if (!ok) {
    // (GOLD FLOW, 24.10.2026: the "none" answer had doubled the check's time) a candidate whose folds, lined up, barely
    // touch the die's (under 40% either way) is left out; the L / W swap is tried only when the fit as it stands found
    // neither an exact fit nor a structure; the first exact fit ends the search
    const near = fits.filter((f) => f.all && f.mean <= 4).slice(0, 2).filter((f) => {
      try { const m = structureOf(die.ref, generateUnit(f.style, f.all), f.k); return m.coverDie >= 0.4 || m.coverOurs >= 0.4; } catch { return false; }
    });
    const chain = (f) => {
      const d = fitDetails(die.ref, f) || f;
      if (d.all && d.mean <= maxMean && agree(d)) return { d };
      const ff = fitFolds(die.ref, d);
      const pol = ff ? fitDetails(die.ref, ff, true) : null;
      let ps = null;
      if (pol?.all) { try { ps = structureOf(die.ref, generateUnit(pol.style, pol.all), pol.k); } catch { ps = null; } }
      return { d, ff, pol, ps };
    };
    const found = (t) => [t.d, t.pol].some((d) => d?.all && d.mean <= maxMean && agree(d)) || t.ff?.structure.ok || t.ps?.ok;
    const tried = [];
    for (const f of near) {
      const t = chain(f);
      tried.push(t);
      if ([t.d, t.pol].some((d) => d?.all && d.mean <= maxMean && agree(d))) break;
      if (!found(t) && f.all.L != null && f.all.W != null && f.all.L !== f.all.W) tried.push(chain({ ...f, all: { ...f.all, L: f.all.W, W: f.all.L } }));
      if (tried.some((x) => [x.d, x.pol].some((d) => d?.all && d.mean <= maxMean && agree(d)))) break;
    }
    // a style's other starting shapes (its fitVariants) when its best fit led nowhere: each fitted on its own and
    // followed the same way (owner, 25.10.2026, METUKA: the tort's best fit over everything, cut details included,
    // stays at the lid of the reference die, 109 on a wall of 70; from the shape with the lid as long as the wall the
    // folds find 90 / 170 / 90)
    if (!tried.some(found)) {
      for (const f of near) {
        const st = STYLES[f.style];
        const board = st.materials && st.params.some((q) => q.key === 'material') ? st.materials[0] : null;
        for (const extra of st.fitVariants || []) {
          // the shape itself, scaled to the die's area, straight to the fold fit (a full fit from it would go back to
          // where the cut details pull it)
          const defs = Object.fromEntries(st.params.filter((q) => q.def != null).map((q) => [q.key, q.def]));
          const all = { ...defs, ...extra, ...(board ? { material: board } : {}) };
          let u0 = null;
          try { u0 = generateUnit(f.style, all); } catch { continue; }
          const k = Math.sqrt((die.ref.w * die.ref.h) / (u0.bbox.w * u0.bbox.h));
          for (const key of st.params.filter((q) => q.main && q.key !== 'caliper' && q.type !== 'choice').map((q) => q.key)) if (Number(all[key]) > 0) all[key] = r2(all[key] * k);
          let ff = null;
          try { ff = fitFolds(die.ref, { style: f.style, all, board, extra: {} }); } catch { ff = null; }
          const pol = ff ? fitDetails(die.ref, ff, true) : null;
          let ps = null;
          if (pol?.all) { try { ps = structureOf(die.ref, generateUnit(pol.style, pol.all), pol.k); } catch { ps = null; } }
          const t = { d: null, ff, pol, ps };
          tried.push(t);
          if (found(t)) break;
        }
        if (tried.some(found)) break;
      }
    }
    const ex = tried.flatMap((t) => [t.d, t.pol]).filter((d) => d?.all && d.mean <= maxMean && agree(d)).sort((a, b) => a.mean - b.mean)[0];
    if (ex) {
      best = ex; ok = true;
      const i = fits.findIndex((f) => f.style === ex.style);
      fits.splice(i, 1); fits.unshift(ex);
    } else {
      const cand = tried.flatMap((t) => [
        t.ff?.structure.ok ? t.ff : null,
        t.ps?.ok ? { style: t.pol.style, params: t.pol.params, foldMean: t.ps.foldMean, structure: t.ps } : null,
      ]).filter(Boolean);
      // the one whose folds and the die's cover each other best (a 1-2-3 bottom against a crash bottom: the crash has 45° glue
      // folds a 1-2-3 die lacks, JobData X2975), then the nearest folds
      const cov = (c) => c.structure.coverDie + c.structure.coverOurs;
      st = cand.sort((a, b) => (Math.abs(cov(b) - cov(a)) > 0.02 ? cov(b) - cov(a) : a.foldMean - b.foldMean))[0] || null;
    }
  }
  const match = ok ? 'exact' : st ? 'structure' : 'none';
  const style = ok ? best.style : st ? st.style : 'none';
  const name = STYLES[style]?.name || style;
  let conflict = '';
  if (named && match === 'none') conflict = `הסגנון ${expectStyle} לא מתאים לקובץ הסכין (סטייה ממוצעת ${best ? best.mean : '?'} מ״מ)`;
  if (expectStyle === 'none' && ok) conflict = `סומן "לא אחד הסגנונות", אבל הסגנון ${best.style} מתאים לקובץ (סטייה ${best.mean} מ״מ)`;
  if (expectStyle === 'none' && st) conflict = `סומן "לא אחד הסגנונות", אבל המבנה של ${name} תואם לקובץ (אותם קפלים, פרטי חיתוך אחרים)`;
  const note = st ? `התאמת מבנה: ${name}. הקפלים זהים (סטייה ${st.structure.foldMean} מ״מ), פרטי החיתוך של הסכינאי שונים (סטייה ${st.structure.cutMean} מ״מ בקו החיתוך)` : '';
  return {
    style, match, params: ok ? best.params : st ? st.params : null, mean: best ? best.mean : null,
    ...(st ? { structure: st.structure } : {}), note,
    size: die.size, fits: fits.map((f) => ({ style: f.style, mean: f.mean, params: f.params })), conflict,
    warning: die.warning, ms: Date.now() - t0,
  };
}
