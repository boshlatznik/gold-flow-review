// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Polygon nesting with no-fit polygons (Clipper Minkowski sums).
// Units: mm in the API, Clipper integers (1/SCALE mm) internally. Sheet origin top-left, y down.
import ClipperPkg from 'clipper-lib';
import { rotation, apply, polygonBBox, polygonArea, simplifyRing } from './geom.mjs';
import { convexDecompose, minkowskiConvex } from './minkowski.mjs';
import { gridLayouts } from './grid.mjs';

const C = ClipperPkg;
const SCALE = 100; // 0.01 mm

const toC = (poly) => poly.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
const fromC = (path) => path.map((p) => [p.X / SCALE, p.Y / SCALE]);

function union(paths) {
  const c = new C.Clipper();
  c.AddPaths(paths, C.PolyType.ptSubject, true);
  const out = new C.Paths();
  c.Execute(C.ClipType.ctUnion, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return out;
}

function offsetPoly(path, delta) {
  if (!delta) return [path];
  const co = new C.ClipperOffset(2, 0.1 * SCALE);
  co.AddPath(path, C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const out = new C.Paths();
  co.Execute(out, delta);
  return out;
}

// Exact rotation of integer points by a multiple of 90° (y-down, same convention as geom.rotation).
function rotC(path, deg) {
  const m = rotation(deg);
  return path.map((p) => ({ X: Math.round(m[0] * p.X + m[2] * p.Y), Y: Math.round(m[1] * p.X + m[3] * p.Y) }));
}

// Grows a polygon by hx horizontally and hy vertically (Minkowski sum with the rectangle
// [-hx,hx]x[-hy,hy]): each edge swept by the rectangle, unioned with the polygon itself.
// Equal gaps use a round offset (exact clearance in every direction).
function growXY(path, hx, hy) {
  if (!hx && !hy) return path;
  if (hx === hy) return largest(offsetPoly(path, hx));
  const pat = [{ X: -hx, Y: -hy }, { X: hx, Y: -hy }, { X: hx, Y: hy }, { X: -hx, Y: hy }];
  const pieces = [path];
  for (let i = 0; i < path.length; i++) {
    const p = path[i], q = path[(i + 1) % path.length];
    const pts = [];
    for (const v of pat) { pts.push({ X: p.X + v.X, Y: p.Y + v.Y }, { X: q.X + v.X, Y: q.Y + v.Y }); }
    const h = hull(pts);
    if (h.length >= 3) pieces.push(h);
  }
  return largest(union(pieces));
}

function largest(paths) {
  return paths.reduce((a, b) => (Math.abs(C.Clipper.Area(b)) > Math.abs(C.Clipper.Area(a)) ? b : a));
}

function hull(pts) {
  const cr = (o, a, b) => (a.X - o.X) * (b.Y - o.Y) - (a.Y - o.Y) * (b.X - o.X);
  pts.sort((a, b) => a.X - b.X || a.Y - b.Y);
  const lo = [], up = [];
  for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = pts.length - 1; i >= 0; i--) { const q = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  up.pop(); lo.pop();
  return lo.concat(up);
}

// Base (rotation 0) nestable polygon of a part type, grown by half the gap per axis.
// With both gaps > 0 it grows a little extra and simplifies back: fewer vertices (fast NFPs)
// while never coming closer than the half gap. With a 0 gap on an axis (common cut) the
// polygon stays exact so shared edges line up.
export function basePolygon(type, hx, hy = hx) {
  let path = toC(type.outline);
  if (!C.Clipper.Orientation(path)) path.reverse();
  const SIMPLIFY = hx > 0 && hy > 0 ? 0.12 : 0;
  let grown = growXY(path, Math.round((hx + (hx ? SIMPLIFY : 0)) * SCALE), Math.round((hy + (hy ? SIMPLIFY : 0)) * SCALE));
  if (SIMPLIFY) {
    const ring = simplifyRing(grown.map((p) => [p.X, p.Y]), SIMPLIFY * SCALE * 0.9);
    grown = ring.map(([X, Y]) => ({ X, Y }));
  }
  grown = C.Clipper.CleanPolygon(grown, 0.02 * SCALE);
  if (!C.Clipper.Orientation(grown)) grown.reverse();
  return grown;
}

// Rotations by 90/270 swap the axes, so those use the base grown with (hy, hx).
export const variantOf = (rot) => ((((rot % 360) + 360) % 360) % 180 === 0 ? 0 : 1);
export function baseVariants(type, hx, hy) {
  const v0 = basePolygon(type, hx, hy);
  return [v0, hx === hy ? v0 : basePolygon(type, hy, hx)];
}

// The nestable shape of a type at a rotation, shifted so its bbox starts at (0,0).
// shape = rot(base) + t, with t = -min(rot(base)); `shift` is t in mm.
function buildShape(type, rot, base) {
  const r = rotC(base, rot);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of r) { minX = Math.min(minX, p.X); minY = Math.min(minY, p.Y); maxX = Math.max(maxX, p.X); maxY = Math.max(maxY, p.Y); }
  const path0 = r.map((p) => ({ X: p.X - minX, Y: p.Y - minY }));
  return {
    type: type.type, rot, path: path0, t: { X: -minX, Y: -minY },
    w: maxX - minX, h: maxY - minY,
    shift: [-minX / SCALE, -minY / SCALE],
    area: Math.abs(C.Clipper.Area(path0)),
  };
}

// Base NFP: A at rotation 0 against B rotated by d (both un-shifted base polygons).
// Uses convex decomposition (fast); falls back to Clipper's Minkowski sum if the
// decomposition does not cover the polygon (degenerate input).
const decompCache = new WeakMap();
function decompose(poly) {
  let d = decompCache.get(poly);
  if (!d) {
    d = convexDecompose(poly);
    const area = d.reduce((s, q) => s + Math.abs(C.Clipper.Area(q)), 0);
    if (Math.abs(area - Math.abs(C.Clipper.Area(poly))) > Math.abs(C.Clipper.Area(poly)) * 1e-4 + 10) d = null;
    decompCache.set(poly, d || false);
  }
  return d || null;
}

export function computeBaseNfp(baseA, baseB, d) {
  const pa = decompose(baseA), pb = decompose(baseB);
  if (pa && pb) {
    const negB = pb.map((q) => rotC(q, d).map((p) => ({ X: -p.X, Y: -p.Y })));
    return minkowskiConvex(pa, negB);
  }
  const negB = rotC(baseB, d).map((p) => ({ X: -p.X, Y: -p.Y }));
  const sum = C.Clipper.MinkowskiSum(negB, baseA, true);
  const inner = baseA.map((p) => ({ X: p.X + negB[0].X, Y: p.Y + negB[0].Y }));
  if (!C.Clipper.Orientation(inner)) inner.reverse();
  return union([...sum, inner]);
}

export const baseKey = (ta, tb, d, va = 0) => ta + '|' + tb + '|' + (((d % 360) + 360) % 360) + '|' + va;

class Packer {
  constructor(shapes, usable, bases, baseCache) {
    this.shapes = shapes; // key -> shape
    this.usable = usable; // {x0,y0,x1,y1} in clipper units
    this.bases = bases; // type -> [base variant 0, variant 1]
    this.baseCache = baseCache; // baseKey -> base NFP paths
    this.nfpCache = new Map();
  }
  // NFP(A@ra, B@rb) = rot(NFP_base(A, B, rb - ra), ra) + tA - tB
  nfp(a, b) {
    const k = a + '|' + b;
    let v = this.nfpCache.get(k);
    if (v) return v;
    const A = this.shapes.get(a), B = this.shapes.get(b);
    const va = variantOf(A.rot), vb = variantOf(B.rot);
    const bk = baseKey(A.type, B.type, B.rot - A.rot, va);
    let base = this.baseCache.get(bk);
    if (!base) { base = computeBaseNfp(this.bases.get(A.type)[va], this.bases.get(B.type)[vb], B.rot - A.rot); this.baseCache.set(bk, base); }
    const dx = A.t.X - B.t.X, dy = A.t.Y - B.t.Y;
    v = base.map((poly) => rotC(poly, A.rot).map((p) => ({ X: p.X + dx, Y: p.Y + dy })));
    this.nfpCache.set(k, v);
    return v;
  }
  // Tries to place a sequence of items; returns placements or null if any item does not fit.
  run(items, objective, rand = null, placedInit = []) {
    const placed = placedInit.slice();
    const U = this.usable;
    for (const it of items) {
      let best = null;
      const top = []; // best few distinct candidates (for randomized choice)
      for (const key of it.keys) {
        const s = this.shapes.get(key);
        const ifp = { x0: U.x0, y0: U.y0, x1: U.x1 - s.w, y1: U.y1 - s.h };
        if (ifp.x1 < ifp.x0 || ifp.y1 < ifp.y0) continue;
        let cands;
        if (!placed.length) {
          cands = [[ifp.x0, ifp.y0]];
        } else {
          const clip = [];
          for (const p of placed) {
            for (const poly of this.nfp(p.key, key)) clip.push(poly.map((q) => ({ X: q.X + p.x, Y: q.Y + p.y })));
          }
          const rect = [{ X: ifp.x0, Y: ifp.y0 }, { X: ifp.x1, Y: ifp.y0 }, { X: ifp.x1, Y: ifp.y1 }, { X: ifp.x0, Y: ifp.y1 }];
          const c = new C.Clipper();
          c.AddPath(rect, C.PolyType.ptSubject, true);
          c.AddPaths(clip, C.PolyType.ptClip, true);
          const feas = new C.Paths();
          c.Execute(C.ClipType.ctDifference, feas, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
          cands = [];
          for (const poly of feas) for (const q of poly) cands.push([q.X, q.Y]);
          // degenerate (zero-width) feasible spots are lost by the difference; add rect corners
          // that lie on no NFP interior as a safety net
        }
        for (const [x, y] of cands) {
          const score = objective(x, y, s, placed, this);
          if (!best || score < best.score) best = { x, y, key, score };
          if (rand) {
            if (top.length < 3 || score < top[top.length - 1].score) {
              if (!top.some((t) => t.score === score)) {
                top.push({ x, y, key, score }); top.sort((a, b) => a.score - b.score); if (top.length > 3) top.pop();
              }
            }
          }
        }
      }
      if (!best) { this.lastProgress = placed; return null; }
      if (rand && top.length > 1) { const r = rand(); best = r < 0.8 ? top[0] : r < 0.95 ? top[1] : top[top.length - 1]; }
      placed.push({ key: best.key, x: best.x, y: best.y, type: it.type });
    }
    return placed;
  }
}

function usedBox(placed, shapes, extra) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of placed) {
    const s = shapes.get(p.key);
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + s.w); y1 = Math.max(y1, p.y + s.h);
  }
  if (extra) { x0 = Math.min(x0, extra.x); y0 = Math.min(y0, extra.y); x1 = Math.max(x1, extra.x + extra.w); y1 = Math.max(y1, extra.y + extra.h); }
  return { x0, y0, x1, y1 };
}

const OBJECTIVES = {
  // fill rows from the top
  top: (x, y) => y * 1e4 + x,
  // fill columns from the left
  left: (x, y) => x * 1e4 + y,
  // keep the lowest occupied edge as high as possible (tight rows)
  bottom: (x, y, s) => (y + s.h) * 1e4 + x,
  // keep the right-most occupied edge as far left as possible (tight columns)
  right: (x, y, s) => (x + s.w) * 1e4 + y,
  // keep the used bounding box as small as possible
  compact: (x, y, s, placed, pk) => {
    const b = usedBox(placed, pk.shapes, { x, y, w: s.w, h: s.h });
    return (b.x1 - b.x0) * (b.y1 - b.y0) + (y + x) * 0.01;
  },
};

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/**
 * types: [{ type, outline, area, ratio, rotations: [0,180,...] }]
 * opts: { sheetW, sheetH, margins: {top,right,bottom,left}, gapX, gapY (or gap), timeLimitMs, maxSets }
 * Returns { sets, placements: [{type, rot, x, y, matrix}], usedW, usedH, utilization, tried }
 */
export function nest(types, opts) {
  const t0 = Date.now();
  const timeLimit = opts.timeLimitMs ?? 30000;
  const hx = (opts.gapX ?? opts.gap ?? 0) / 2, hy = (opts.gapY ?? opts.gap ?? 0) / 2;
  const m = { top: 10, right: 10, bottom: 10, left: 10, ...(opts.margins || {}) };
  // shapes are grown by half the gap, so the usable rect grows by the same amount
  const usable = {
    x0: Math.round((m.left - hx) * SCALE), y0: Math.round((m.top - hy) * SCALE),
    x1: Math.round((opts.sheetW - m.right + hx) * SCALE), y1: Math.round((opts.sheetH - m.bottom + hy) * SCALE),
  };
  const bases = new Map(types.map((t) => [t.type, baseVariants(t, hx, hy)]));
  const shapes = new Map();
  for (const t of types) for (const r of t.rotations) shapes.set(t.type + '@' + r, buildShape(t, r, bases.get(t.type)[variantOf(r)]));
  const pk = new Packer(shapes, usable, bases, new Map(opts.baseNfps || []));

  const setArea = types.reduce((s, t) => s + t.area * t.ratio, 0);
  const usableArea = (opts.sheetW - m.left - m.right) * (opts.sheetH - m.top - m.bottom);
  const upper = Math.min(opts.maxSets ?? Infinity, Math.floor(usableArea / setArea));

  const itemsFor = (N, order, rand) => {
    const per = types.map((t) => ({ t, n: N * t.ratio }));
    let items = [];
    if (order === 'interleave') {
      for (let i = 0; i < N; i++) for (const { t } of per) for (let k = 0; k < t.ratio; k++) items.push(t);
    } else {
      for (const { t, n } of per.sort((a, b) => b.t.area - a.t.area)) for (let i = 0; i < n; i++) items.push(t);
      if (order === 'random') {
        // keep big-first tendency but shuffle locally
        items = items.map((t, i) => ({ t, k: i + rand() * items.length * 0.5 })).sort((a, b) => a.k - b.k).map((o) => o.t);
      }
    }
    return items.map((t) => {
      let rots = t.rotations;
      if (order === 'random' && rots.length > 1 && rand() < 0.3) rots = [rots[(rand() * rots.length) | 0]];
      return { type: t.type, keys: rots.map((r) => t.type + '@' + r) };
    });
  };

  const OBJ_NAMES = Object.keys(OBJECTIVES);
  const strategies = [];
  for (const order of ['area', 'interleave']) for (const obj of OBJ_NAMES) strategies.push({ order, obj });

  let best = null, tried = 0;
  // Tries layouts for N sets until one succeeds (or all, when wantAll) or the budget runs out.
  const attempt = (N, budgetEnd, wantAll, maxIter = Infinity) => {
    const found = [];
    const rand = rng(N * 7919 + 17 + (opts.seed || 0) * 104729);
    for (let i = 0; i < maxIter && Date.now() < budgetEnd; i++) {
      const det = i < strategies.length;
      const st = det ? strategies[i] : { order: rand() < 0.75 ? 'area' : 'random', obj: OBJ_NAMES[(rand() * OBJ_NAMES.length) | 0], grasp: true };
      tried++;
      const placed = pk.run(itemsFor(N, st.order, rand), OBJECTIVES[st.obj], st.grasp ? rand : null);
      if (opts.debug && !placed) console.log('N', N, JSON.stringify(st), 'placed', pk.lastProgress.length);
      if (placed) { found.push({ placed, st }); if (!wantAll) break; }
      if (wantAll && found.length >= 6) break;
    }
    return found;
  };

  const deadline = t0 + timeLimit;
  // quick deterministic probe from a mid estimate, then walk up (or down)
  let N = Math.max(1, Math.floor(upper * 0.6));
  const quick = (n) => attempt(n, deadline, false, strategies.length); // deterministic strategies only
  // startN (nestCount): only counts from startN up matter (a grid already holds startN - 1): try it with the whole
  // budget, randomized too, and climb from there; nothing below it
  if (opts.startN) {
    N = Math.min(upper, opts.startN);
    const r = N >= 1 ? attempt(N, deadline, false) : [];
    if (r.length) {
      best = { N, ...r[0] };
      for (N = N + 1; N <= upper && Date.now() < deadline; N++) {
        const res = attempt(N, deadline, false);
        if (!res.length) break;
        best = { N, ...res[0] };
      }
    }
  }
  let r0 = opts.startN ? [] : quick(N);
  if (opts.startN) { /* done above */ } else if (r0.length) {
    best = { N, ...r0[0] };
    for (N = N + 1; N <= upper && Date.now() < deadline; N++) {
      const res = attempt(N, deadline, false);
      if (!res.length) break;
      best = { N, ...res[0] };
    }
  } else if (!opts.startN) {
    for (N = N - 1; N >= 1; N--) {
      const res = attempt(N, Date.now() + Math.max(2000, deadline - Date.now()), false);
      if (res.length) { best = { N, ...res[0] }; break; }
    }
  }
  // polish: among a few more successful layouts for the best N, keep the most compact one
  const area = (p) => { const b = usedBox(p, shapes); return (b.x1 - b.x0) * (b.y1 - b.y0); };
  if (best) {
    const more = attempt(best.N, Date.now() + (opts.polishMs ?? 5000), true);
    for (const r of more) if (area(r.placed) < area(best.placed)) best = { N: best.N, ...r };
  }

  // regular step-and-repeat layouts (what die makers prefer): a pure grid for a single element,
  // or a grid block of the biggest element with the others filled around it. Preferred over the
  // free-form result whenever they hold at least as many sets.
  if (opts.grid !== false) {
    const g = gridSearch(types, pk, usable, upper, opts.style === 'grid' ? 0 : (best ? best.N : 0), itemsFor, Date.now() + (opts.gridMs ?? 4000));
    tried += g.tried;
    // style 'grid': always take the regular layout when one exists, even with fewer sets
    if (g.best && (!best || g.best.N >= best.N || opts.style === 'grid')) best = g.best;
  }
  if (!best) return { sets: 0, placements: [], tried, upperBound: upper, elapsedMs: Date.now() - t0 };

  const typeById = new Map(types.map((t) => [t.type, t]));
  const placements = best.placed.map((p) => {
    const s = shapes.get(p.key);
    const tx = p.x / SCALE + s.shift[0], ty = p.y / SCALE + s.shift[1];
    // page-mm (source) -> sheet-mm
    const R = rotation(s.rot);
    const matrix = [R[0], R[1], R[2], R[3], tx, ty];
    const outline = typeById.get(p.type).outline.map(([x, y]) => apply(matrix, x, y));
    return { type: p.type, rot: s.rot, matrix, outline };
  });
  // used extent of the real (not grown) outlines
  let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity;
  for (const pl of placements) { const b = polygonBBox(pl.outline); ux0 = Math.min(ux0, b.x0); uy0 = Math.min(uy0, b.y0); ux1 = Math.max(ux1, b.x1); uy1 = Math.max(uy1, b.y1); }
  const partsArea = placements.reduce((s, p) => s + Math.abs(polygonArea(p.outline)), 0);
  return {
    sets: best.N, strategy: best.st, regular: !!best.st.grid, placements,
    used: { x0: ux0, y0: uy0, x1: ux1, y1: uy1, w: ux1 - ux0, h: uy1 - uy0 },
    minSheet: { w: ux1 - ux0 + m.left + m.right, h: uy1 - uy0 + m.top + m.bottom },
    utilization: partsArea / (opts.sheetW * opts.sheetH),
    upperBound: upper, tried, elapsedMs: Date.now() - t0,
  };
}

// Grid / hybrid search. Returns { best: { N, placed, st } | null, tried }.
function gridSearch(types, pk, usable, upper, minN, itemsFor, budgetEnd) {
  let tried = 0, best = null;
  const big = types.reduce((a, b) => (b.area * b.ratio > a.area * a.ratio ? b : a));
  const grids = gridLayouts(pk, usable, big.type, big.rotations, 8);
  const asPlaced = (pos) => pos.map((p) => ({ key: p.key, x: p.x, y: p.y, type: big.type }));
  if (types.length === 1) {
    for (const g of grids) {
      tried++;
      const N = Math.floor(g.count / big.ratio);
      if (N > 0 && (!best || N > best.N)) best = { N, placed: asPlaced(g.positions.slice(0, N * big.ratio)), st: { grid: true, pattern: g.pattern } };
    }
    return { best, tried };
  }
  // hybrid: take N*ratio grid units (row by row, or column by column), fill the rest around them
  const others = (N, rand) => itemsFor(N, rand ? 'random' : 'area', rand).filter((it) => it.type !== big.type);
  const objs = Object.values(OBJECTIVES);
  const rand = rng(4242);
  for (let N = Math.max(1, minN); N <= upper && Date.now() < budgetEnd; N++) {
    const inits = [];
    for (const g of grids) {
      if (g.count < N * big.ratio) continue;
      for (const major of ['row', 'col']) for (const mode of ['start', 'end', 'split']) {
        const cells = selectCells(g.positions, N * big.ratio, major, mode);
        if (cells) inits.push({ init: asPlaced(cells), pattern: g.pattern });
      }
    }
    if (!inits.length) break;
    let found = null;
    // deterministic pass, then randomized (GRASP) passes until this N's share of the budget is used
    const nEnd = Math.min(budgetEnd, Date.now() + Math.max(800, (budgetEnd - Date.now()) / 2));
    outer: for (let pass = 0; Date.now() < nEnd; pass++) {
      for (const { init, pattern } of inits) {
        const list = pass === 0 ? objs : [objs[(rand() * objs.length) | 0]];
        for (const obj of list) {
          if (Date.now() > nEnd) break outer;
          tried++;
          const placed = pk.run(others(N, pass ? rand : null), obj, pass ? rand : null, init);
          if (placed) { found = { N, placed, st: { grid: true, hybrid: true, pattern } }; break outer; }
        }
      }
    }
    if (!found) break;
    best = found;
  }
  return { best, tried };
}

// Picks m grid cells: whole rows (or columns) first; the last, partial line takes its cells from
// the start, the end, or both ends ('split') so the free space for other elements differs.
function selectCells(positions, m, major, mode) {
  if (positions.length < m) return null;
  const lineOf = (p) => (major === 'row' ? p.row : p.col), posIn = (p) => (major === 'row' ? p.col : p.row);
  const lines = new Map();
  for (const p of positions) { const k = lineOf(p); if (!lines.has(k)) lines.set(k, []); lines.get(k).push(p); }
  const out = [];
  for (const k of [...lines.keys()].sort((a, b) => a - b)) {
    const line = lines.get(k).sort((a, b) => posIn(a) - posIn(b));
    const need = m - out.length;
    if (need <= 0) break;
    if (line.length <= need) { out.push(...line); continue; }
    if (mode === 'start') out.push(...line.slice(0, need));
    else if (mode === 'end') out.push(...line.slice(line.length - need));
    else { const a = Math.ceil(need / 2); out.push(...line.slice(0, a), ...line.slice(line.length - (need - a))); }
  }
  return out.length === m ? out : null;
}
