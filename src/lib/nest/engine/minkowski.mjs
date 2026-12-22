// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Fast Minkowski sums of simple polygons via convex decomposition:
//   A ⊕ B = ∪ (Ai ⊕ Bj) over convex pieces Ai of A and Bj of B,
// where each convex sum is the convex hull of the pairwise vertex sums.
// Points are Clipper-style {X, Y} integers.
import ClipperPkg from 'clipper-lib';

const C = ClipperPkg;

const cross = (o, a, b) => (a.X - o.X) * (b.Y - o.Y) - (a.Y - o.Y) * (b.X - o.X);

function signedArea(p) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j].X * p[i].Y - p[i].X * p[j].Y;
  return a / 2;
}

// Removes duplicate and collinear vertices; returns a positively oriented ring.
function cleanRing(path) {
  let p = path.filter((q, i) => { const r = path[(i + path.length - 1) % path.length]; return q.X !== r.X || q.Y !== r.Y; });
  let changed = true;
  while (changed && p.length > 3) {
    changed = false;
    for (let i = 0; i < p.length; i++) {
      const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length];
      if (cross(a, b, c) === 0) { p.splice(i, 1); changed = true; break; }
    }
  }
  if (signedArea(p) < 0) p = p.slice().reverse();
  return p;
}

function inTriangle(p, a, b, c) {
  return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
}

// Ear-clipping triangulation of a positively oriented simple polygon; returns index triples.
function triangulate(p) {
  const idx = p.map((_, i) => i);
  const tris = [];
  let guard = 0;
  // strict: no other vertex inside or on the ear; relaxed: none strictly inside (pinch points)
  const strictlyInside = (q, a, b, c) => cross(a, b, q) > 0 && cross(b, c, q) > 0 && cross(c, a, q) > 0;
  while (idx.length > 3 && guard++ < 100000) {
    let clipped = false;
    for (const test of [inTriangle, strictlyInside]) {
      for (let k = 0; k < idx.length; k++) {
        const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
        const a = p[i0], b = p[i1], c = p[i2];
        if (cross(a, b, c) <= 0) continue; // reflex
        let ear = true;
        for (const j of idx) {
          if (j === i0 || j === i1 || j === i2) continue;
          const q = p[j];
          if ((q.X === a.X && q.Y === a.Y) || (q.X === b.X && q.Y === b.Y) || (q.X === c.X && q.Y === c.Y)) continue;
          if (test(q, a, b, c)) { ear = false; break; }
        }
        if (!ear) continue;
        tris.push([i0, i1, i2]);
        idx.splice(k, 1);
        clipped = true;
        break;
      }
      if (clipped) break;
    }
    if (!clipped) break; // degenerate input; the caller checks the area and falls back
  }
  if (idx.length === 3) tris.push(idx.slice());
  return tris;
}

// Hertel-Mehlhorn: merge triangles across diagonals while the result stays convex.
export function convexDecompose(path) {
  // snapped outlines can touch themselves; split them into simple rings first
  const simple = C.Clipper.SimplifyPolygon(path, C.PolyFillType.pftNonZero);
  if (simple.length !== 1) return simple.flatMap((r) => (C.Clipper.Orientation(r) === C.Clipper.Orientation(path) ? decomposeSimple(r) : []));
  return decomposeSimple(simple[0]);
}

function decomposeSimple(path) {
  const p = cleanRing(path);
  if (p.length < 3) return [];
  let polys = triangulate(p).map((t) => t.slice());
  const isConvexAt = (poly, k) => {
    const a = p[poly[(k + poly.length - 1) % poly.length]], b = p[poly[k]], c = p[poly[(k + 1) % poly.length]];
    return cross(a, b, c) >= 0;
  };
  let merged = true;
  while (merged) {
    merged = false;
    const owner = new Map();
    polys.forEach((poly, pi) => poly.forEach((v, k) => owner.set(v + ',' + poly[(k + 1) % poly.length], pi)));
    outer: for (let pi = 0; pi < polys.length; pi++) {
      const P = polys[pi];
      for (let k = 0; k < P.length; k++) {
        const a = P[k], b = P[(k + 1) % P.length];
        const qi = owner.get(b + ',' + a);
        if (qi === undefined || qi === pi) continue;
        const Q = polys[qi];
        // P: ... a b ...  Q: ... b a ...  -> merged: P from b to a, then Q from a (exclusive) to b (exclusive)
        const kb = (k + 1) % P.length;
        const part1 = [];
        for (let s = kb, n = 0; n < P.length; s = (s + 1) % P.length, n++) part1.push(P[s]); // b ... a
        const qa = Q.indexOf(a);
        const part2 = [];
        for (let s = (qa + 1) % Q.length; Q[s] !== b; s = (s + 1) % Q.length) part2.push(Q[s]);
        const M = part1.concat(part2);
        const ia = M.indexOf(a), ib = M.indexOf(b);
        if (!isConvexAt(M, ia) || !isConvexAt(M, ib)) continue;
        polys[pi] = M;
        polys.splice(qi, 1);
        merged = true;
        break outer;
      }
    }
  }
  return polys.map((poly) => poly.map((i) => p[i]));
}

// Convex hull (monotone chain), positively oriented.
function hull(pts) {
  pts.sort((a, b) => a.X - b.X || a.Y - b.Y);
  const lower = [], upper = [];
  for (const q of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const q = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

// A ⊕ B from convex decompositions (arrays of convex rings).
export function minkowskiConvex(partsA, partsB) {
  // Union hierarchically: Ai ⊕ B for each piece Ai first (pieces of one row overlap a lot and
  // merge into few polygons), then pairwise merges - far cheaper than one giant union.
  let groups = partsA.map((a) => {
    const row = [];
    for (const b of partsB) {
      const pts = [];
      for (const p of a) for (const q of b) pts.push({ X: p.X + q.X, Y: p.Y + q.Y });
      const h = hull(pts);
      if (h.length >= 3) row.push(h);
    }
    return unionPaths(row);
  });
  while (groups.length > 1) {
    const next = [];
    for (let i = 0; i < groups.length; i += 2) next.push(i + 1 < groups.length ? unionPaths(groups[i].concat(groups[i + 1])) : groups[i]);
    groups = next;
  }
  return groups[0] || [];
}

function unionPaths(paths) {
  const c = new C.Clipper();
  c.AddPaths(paths, C.PolyType.ptSubject, true);
  const out = new C.Paths();
  c.Execute(C.ClipType.ctUnion, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return out;
}
